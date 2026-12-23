import { createServer, request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';
import { fileURLToPath } from 'node:url';
import { PORTS } from './config.mjs';

const DEFAULT_ADMIN_UPSTREAM = 'https://console.moyaoai.com';
const DEFAULT_SHOP_UPSTREAM = 'https://moyaoai.com';
const MAX_BODY_BYTES = 1024 * 1024;
const FORWARD_REQ_HEADERS = ['content-type', 'accept', 'cache-control', 'vendure-api-key', 'last-event-id'];

function parseUpstream(raw, fallback) {
  const url = new URL(raw || fallback);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Vendure 上游地址协议无效');
  }
  return url;
}

export function createVendureGatewayServer({
  adminUpstream = process.env.ID_VENDURE_ADMIN_UPSTREAM || DEFAULT_ADMIN_UPSTREAM,
  shopUpstream = process.env.ID_VENDURE_SHOP_UPSTREAM || DEFAULT_SHOP_UPSTREAM
} = {}) {
  const adminUrl = parseUpstream(adminUpstream, DEFAULT_ADMIN_UPSTREAM);
  const shopUrl = parseUpstream(shopUpstream, DEFAULT_SHOP_UPSTREAM);

  const routes = new Map([
    ['/admin-api', { base: adminUrl, stream: false }],
    ['/shop-api', { base: shopUrl, stream: false }],
    ['/storefront-realtime/mail-events', { base: shopUrl, stream: true }]
  ]);

  return createServer((req, res) => {
    const rawUrl = req.url || '/';
    const route = req.method === 'POST' ? routes.get(rawUrl) : null;
    if (!route) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    const chunks = [];
    let bodyBytes = 0;
    let aborted = false;

    const fail = (status, message) => {
      if (aborted || res.headersSent || res.destroyed) return;
      aborted = true;
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: message }));
    };

    req.on('data', (chunk) => {
      if (aborted) return;
      bodyBytes += chunk.byteLength;
      if (bodyBytes > MAX_BODY_BYTES) {
        fail(413, 'Request body too large');
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.once('error', () => fail(400, 'Bad Request'));

    req.once('end', () => {
      if (aborted || res.destroyed) return;
      const body = Buffer.concat(chunks);
      const target = new URL(rawUrl, route.base);
      const headers = {
        host: target.host,
        'content-length': String(body.byteLength),
        'accept-encoding': 'identity'
      };
      for (const name of FORWARD_REQ_HEADERS) {
        const value = req.headers[name];
        if (typeof value === 'string' && value.length <= 2048 && !/[\r\n]/.test(value)) {
          headers[name] = value;
        }
      }

      const transport = target.protocol === 'https:' ? requestHttps : requestHttp;
      const upstream = transport({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: target.pathname,
        method: 'POST',
        headers,
        ...(target.protocol === 'https:' ? { rejectUnauthorized: true } : {})
      }, (upstreamRes) => {
        const outHeaders = { 'cache-control': 'no-store' };
        const ct = upstreamRes.headers['content-type'];
        if (typeof ct === 'string') outHeaders['content-type'] = ct;
        if (route.stream || ct?.startsWith('text/event-stream')) {
          outHeaders['x-accel-buffering'] = 'no';
          outHeaders['x-content-type-options'] = 'nosniff';
        } else if (typeof upstreamRes.headers['content-length'] === 'string') {
          outHeaders['content-length'] = upstreamRes.headers['content-length'];
        }
        res.writeHead(upstreamRes.statusCode || 502, outHeaders);
        if (route.stream) res.flushHeaders?.();
        upstreamRes.on('data', (chunk) => {
          if (!res.destroyed && !res.writableEnded) {
            if (!res.write(chunk)) {
              upstreamRes.pause();
              res.once('drain', () => upstreamRes.resume());
            }
          }
        });
        upstreamRes.once('end', () => {
          if (!res.destroyed && !res.writableEnded) res.end();
        });
        upstreamRes.once('error', () => {
          if (!res.destroyed && !res.writableEnded) res.end();
        });
      });

      const cancelUpstream = () => upstream.destroy();
      res.once('close', cancelUpstream);
      req.once('aborted', cancelUpstream);

      if (!route.stream) {
        upstream.setTimeout(25_000, () => {
          upstream.destroy(Object.assign(new Error('Upstream timeout'), { code: 'ETIMEDOUT' }));
        });
      }

      upstream.once('error', (err) => {
        res.removeListener('close', cancelUpstream);
        req.removeListener('aborted', cancelUpstream);
        if (!res.headersSent && !res.destroyed) {
          const status = err?.code === 'ETIMEDOUT' ? 504 : 502;
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ error: status === 504 ? 'Upstream timeout' : 'Upstream unavailable' }));
        } else if (!res.destroyed && !res.writableEnded) {
          res.end();
        }
      });

      upstream.end(body);
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT || PORTS.vendureGateway);
  const server = createVendureGatewayServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Vendure 本机回环网关已监听：http://127.0.0.1:${port}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
