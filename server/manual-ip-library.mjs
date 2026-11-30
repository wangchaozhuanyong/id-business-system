import { createHash, randomBytes, randomInt } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, connect as netConnect, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { parseBitBrowserProxyInput } from '../modules/recharge/bitbrowser/proxy-input.mjs';
import { isProxyType } from '../modules/recharge/bitbrowser/proxy-types.mjs';
import { extractBitBrowserProxy } from './bitbrowser-proxy-extraction.mjs';
import { ManualRenewalError } from './manual-renewal-records.mjs';

export const bitProxyPrefix = 'bit:';
const bitTicketPrefix = 'bit-';
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const poolIdPattern = /^[1-9]\d{0,15}$/;
const plans = new Set(['plus', 'pro100', 'pro200', 'pro500']);
const ticketLifetimeMs = 120_000;
const probeTimeoutMs = 10_000;
const autoProbeDeadlineMs = 20_000;
const probeConcurrency = 4;
const maxHeaderBytes = 16_384;
const maxTraceBodyBytes = 16_384;
const traceHost = 'www.cloudflare.com';
const tracePort = 443;
const tracePath = '/cdn-cgi/trace';

const manualTransports = Object.freeze({
  http: 'http',
  https: 'https',
  socks4: 'socks4',
  socks: 'socks5h',
  socks5: 'socks5h',
  socks5h: 'socks5h'
});

const nonPublicProxyAddresses = new BlockList();
nonPublicProxyAddresses.addSubnet('192.0.0.0', 24, 'ipv4');
nonPublicProxyAddresses.addSubnet('192.88.99.0', 24, 'ipv4');
nonPublicProxyAddresses.addSubnet('2001::', 23, 'ipv6');
nonPublicProxyAddresses.addSubnet('2002::', 16, 'ipv6');
nonPublicProxyAddresses.addSubnet('3fff::', 20, 'ipv6');

const fingerprint = value => createHash('sha256').update(value).digest('hex');
const gatewayHost = value => value.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

export function publicIp(value) {
  const kind = isIP(value);
  if (kind === 4) {
    const [a, b, c] = value.split('.').map(Number);
    return a !== 0 && a !== 10 && a !== 127 && a < 224 &&
      !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)))) && !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
  }
  return kind === 6 && /^[23][0-9a-f]{0,3}:/i.test(value) && !/^2001:db8/i.test(value) && !value.includes('%');
}

function isUsableHost(host) {
  if (isIP(host)) return publicIp(host) && !nonPublicProxyAddresses.check(host, 'ipv' + isIP(host));
  return host.includes('.') && !/(?:^|\.)(?:local|localhost|internal|lan|home\.arpa)$/i.test(host);
}

/**
 * Normalize a proxy URL into the canonical transport form accepted by the manual browser relay.
 */
export function normalizeManualBrowserProxy(raw) {
  if (typeof raw !== 'string' || raw.length > 2048 || !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ||
      /[\s\\?#]/.test(raw)) return null;
  try {
    const source = new URL(raw);
    const protocol = source.protocol.slice(0, -1);
    if (!Object.hasOwn(manualTransports, protocol)) return null;
    const transport = manualTransports[protocol];
    const socks = transport === 'socks4' || transport === 'socks5h';
    const url = socks ? new URL('http:' + raw.slice(raw.indexOf(':') + 1)) : source;
    const portText = source.port || (socks ? '1080' : transport === 'https' ? '443' : '80');
    const port = Number(portText);
    if (!url.hostname || url.pathname !== '/' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    const host = gatewayHost(url.hostname);
    if (!isUsableHost(host)) return null;
    const user = decodeURIComponent(url.username);
    const pass = decodeURIComponent(url.password);
    if (/[\x00-\x1f\x7f]/.test(user + pass) || (raw.includes('@') && !user)) return null;
    if (transport === 'socks4' ? Boolean(pass) : Boolean(user) !== Boolean(pass)) return null;
    if (!socks && user.includes(':')) return null;
    if (transport === 'socks5h' && Math.max(Buffer.byteLength(user), Buffer.byteLength(pass)) > 255) return null;
    const auth = user ? encodeURIComponent(user) + (pass ? ':' + encodeURIComponent(pass) : '') + '@' : '';
    const address = transport + '://' + auth + url.hostname.replace(/\.$/, '') + ':' + portText;
    if (address.length > 2048) return null;
    return { protocol, transport, address, host, port, username: user, password: pass };
  } catch {
    return null;
  }
}

const sessionPattern = /(?:\{|%7b)session(?:\}|%7d)/gi;

function substituteSessionPlaceholder(raw) {
  if (!sessionPattern.test(raw)) return raw;
  sessionPattern.lastIndex = 0;
  const session = String(10_000_000 + randomInt(90_000_000));
  return raw.replace(sessionPattern, session);
}

export function parseExitTrace(body) {
  if (typeof body !== 'string' || Buffer.byteLength(body) > maxTraceBodyBytes)
    throw new ManualRenewalError(422, '出口检测返回无效资料');
  const ips = [...body.matchAll(/^ip=([^\r\n]+)$/gm)].map(match => match[1].trim());
  const countries = [...body.matchAll(/^loc=([A-Z]{2})\r?$/gm)].map(match => match[1]);
  if (ips.length !== 1 || countries.length !== 1 || !publicIp(ips[0]) || countries[0] === 'XX')
    throw new ManualRenewalError(422, '无法核实公网出口及国家');
  return { ip: ips[0], countryCode: countries[0], source: 'Cloudflare trace' };
}

async function pinPublicGateway(host, { resolve = dnsLookup, timeout = 3000 } = {}) {
  const family = isIP(host);
  let records;
  if (family) {
    records = [{ address: host, family }];
  } else {
    let timer;
    try {
      records = await Promise.race([
        resolve(host + '.', { all: true }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('dns_timeout')), timeout);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  if (!Array.isArray(records) || !records.length || records.length > 64 || records.some(record =>
    !publicIp(record?.address) || isIP(record.address) !== record.family ||
    nonPublicProxyAddresses.check(record.address, 'ipv' + record.family))) {
    throw new Error('unsafe_gateway');
  }
  return records.find(record => record.family === 4) ?? records[0];
}

function createSocketReader(socket, signal) {
  let buffer = Buffer.alloc(0);
  let ended = false;
  let failure = null;
  const waiters = [];

  const wake = () => {
    while (waiters.length) {
      const waiter = waiters[0];
      const settled = waiter.tryResolve();
      if (!settled) break;
      waiters.shift();
    }
  };
  const onData = chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > maxHeaderBytes + maxTraceBodyBytes) {
      failure = new Error('response_too_large');
      cleanup();
    }
    wake();
  };
  const onEnd = () => {
    ended = true;
    wake();
  };
  const onError = error => {
    failure = error || new Error('socket_error');
    wake();
  };
  const onAbort = () => {
    failure = new Error('aborted');
    wake();
  };
  function cleanup() {
    socket.off('data', onData);
    socket.off('end', onEnd);
    socket.off('close', onEnd);
    socket.off('error', onError);
    signal.removeEventListener('abort', onAbort);
  }
  socket.on('data', onData);
  socket.once('end', onEnd);
  socket.once('close', onEnd);
  socket.once('error', onError);
  signal.addEventListener('abort', onAbort, { once: true });

  function wait(tryResolve) {
    return new Promise((resolve, reject) => {
      const item = {
        tryResolve() {
          if (failure) { reject(failure); return true; }
          const value = tryResolve();
          if (value !== undefined) { resolve(value); return true; }
          if (ended) { reject(new Error('unexpected_eof')); return true; }
          return false;
        }
      };
      if (!item.tryResolve()) waiters.push(item);
    });
  }

  return {
    readExact(size) {
      if (size === 0) return Promise.resolve(Buffer.alloc(0));
      return wait(() => {
        if (buffer.length < size) return undefined;
        const out = buffer.subarray(0, size);
        buffer = buffer.subarray(size);
        return out;
      });
    },
    readUntil(delimiter, maxBytes = maxHeaderBytes) {
      return wait(() => {
        const index = buffer.indexOf(delimiter);
        if (index >= 0) {
          const end = index + delimiter.length;
          const out = buffer.subarray(0, end);
          buffer = buffer.subarray(end);
          return out;
        }
        if (buffer.length > maxBytes) throw new Error('header_too_large');
        return undefined;
      });
    },
    readAllToEnd(maxBytes = maxTraceBodyBytes) {
      return new Promise((resolve, reject) => {
        const item = {
          tryResolve() {
            if (failure) { reject(failure); return true; }
            if (buffer.length > maxBytes) { reject(new Error('body_too_large')); return true; }
            if (ended) {
              const out = buffer;
              buffer = Buffer.alloc(0);
              resolve(out);
              return true;
            }
            return false;
          }
        };
        if (!item.tryResolve()) waiters.push(item);
      });
    },
    detach() {
      cleanup();
      const tail = buffer;
      buffer = Buffer.alloc(0);
      if (tail.length) socket.unshift(tail);
    }
  };
}

async function readChunkedBody(httpReader) {
  const chunks = [];
  let total = 0;
  while (true) {
    const line = (await httpReader.readUntil(Buffer.from('\r\n'), 128)).toString('ascii');
    const sizeText = line.slice(0, -2).split(';', 1)[0].trim();
    if (!/^[0-9a-f]+$/i.test(sizeText)) throw new Error('invalid_chunk_size');
    const size = Number.parseInt(sizeText, 16);
    if (size === 0) {
      while ((await httpReader.readUntil(Buffer.from('\r\n'), maxHeaderBytes)).length > 2) {}
      return Buffer.concat(chunks).toString('utf8');
    }
    total += size;
    if (total > maxTraceBodyBytes) throw new Error('chunk_overflow');
    const part = await httpReader.readExact(size);
    const crlf = await httpReader.readExact(2);
    if (crlf[0] !== 0x0d || crlf[1] !== 0x0a) throw new Error('invalid_chunk_end');
    chunks.push(part);
  }
}

async function connectHttpTunnel(socket, reader, host, port, username, password) {
  const auth = username || password
    ? `Proxy-Authorization: Basic ${Buffer.from(`${username}:${password}`).toString('base64')}\r\n` : '';
  socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}Proxy-Connection: Keep-Alive\r\n\r\n`);
  const head = (await reader.readUntil(Buffer.from('\r\n\r\n'))).toString('latin1');
  const statusLine = head.split('\r\n', 1)[0];
  if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) throw new Error('proxy_connect_failed');
}

async function connectSocks5Tunnel(socket, reader, host, port, username, password) {
  const hasAuth = Boolean(username || password);
  const method = hasAuth ? 0x02 : 0x00;
  socket.write(Buffer.from([0x05, 0x01, method]));
  const greeting = await reader.readExact(2);
  if (greeting[0] !== 0x05 || greeting[1] !== method) throw new Error('socks5_method_rejected');
  if (hasAuth) {
    const u = Buffer.from(username, 'utf8');
    const p = Buffer.from(password, 'utf8');
    socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
    const auth = await reader.readExact(2);
    if (auth[0] !== 0x01 || auth[1] !== 0x00) throw new Error('socks5_auth_failed');
  }
  const target = Buffer.from(host, 'ascii');
  socket.write(Buffer.concat([
    Buffer.from([0x05, 0x01, 0x00, 0x03, target.length]),
    target,
    Buffer.from([(port >> 8) & 0xff, port & 0xff])
  ]));
  const reply = await reader.readExact(4);
  if (reply[0] !== 0x05 || reply[1] !== 0x00) throw new Error('socks5_connect_failed');
  const atyp = reply[3];
  const addrLen = atyp === 0x01 ? 4 : atyp === 0x04 ? 16 : atyp === 0x03 ? (await reader.readExact(1))[0] : 0;
  if (!addrLen) throw new Error('socks5_invalid_reply');
  await reader.readExact(addrLen + 2);
}

async function connectSocks4Tunnel(socket, reader, host, port, username, resolve) {
  const answer = await resolve(host, { family: 4 });
  const address = Array.isArray(answer) ? answer[0]?.address : answer?.address;
  const octets = String(address || '').split('.').map(Number);
  if (octets.length !== 4 || octets.some(n => !Number.isInteger(n) || n < 0 || n > 255))
    throw new Error('socks4_target_invalid');
  const userBytes = Buffer.from(username || '', 'utf8');
  socket.write(Buffer.concat([
    Buffer.from([0x04, 0x01, (port >> 8) & 0xff, port & 0xff, ...octets]),
    userBytes,
    Buffer.from([0x00])
  ]));
  const reply = await reader.readExact(8);
  if (reply[0] !== 0x00 || reply[1] !== 0x5a) throw new Error('socks4_connect_failed');
}

function waitSocketConnect(socket, eventName, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.off(eventName, onReady);
      socket.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onReady = () => { cleanup(); resolve(); };
    const onError = error => { cleanup(); reject(error); };
    const onAbort = () => { cleanup(); socket.destroy(); reject(new Error('aborted')); };
    socket.once(eventName, onReady);
    socket.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Pure Node.js proxy exit probe targeting Cloudflare trace through a pinned gateway.
 */
export function createManualProxyExitProbe({
  resolve = dnsLookup,
  connectTcp = netConnect,
  connectTls = tlsConnect,
  targetHost = traceHost,
  targetPort = tracePort,
  targetPath = tracePath,
  rejectUnauthorized = true
} = {}) {
  return async (proxyUrl, timeoutMs = probeTimeoutMs) => {
    const parsed = normalizeManualBrowserProxy(proxyUrl);
    if (!parsed) throw new ManualRenewalError(422, '出口国家检测失败，请检查线路后重试');
    const started = performance.now();
    const timeout = Math.max(1, Math.min(probeTimeoutMs, timeoutMs));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let outerSocket;
    let innerSocket;
    try {
      const pinned = await pinPublicGateway(parsed.host, { resolve, timeout: Math.min(3000, timeout) });
      controller.signal.throwIfAborted();
      outerSocket = parsed.transport === 'https'
        ? connectTls({
            host: pinned.address,
            port: parsed.port,
            family: pinned.family,
            servername: isIP(parsed.host) ? undefined : parsed.host,
            rejectUnauthorized
          })
        : connectTcp({ host: pinned.address, port: parsed.port, family: pinned.family });
      await waitSocketConnect(outerSocket, parsed.transport === 'https' ? 'secureConnect' : 'connect', controller.signal);
      const tunnelReader = createSocketReader(outerSocket, controller.signal);
      if (parsed.transport === 'http' || parsed.transport === 'https') {
        await connectHttpTunnel(outerSocket, tunnelReader, targetHost, targetPort, parsed.username, parsed.password);
      } else if (parsed.transport === 'socks5h') {
        await connectSocks5Tunnel(outerSocket, tunnelReader, targetHost, targetPort, parsed.username, parsed.password);
      } else {
        await connectSocks4Tunnel(outerSocket, tunnelReader, targetHost, targetPort, parsed.username, resolve);
      }
      tunnelReader.detach();

      innerSocket = connectTls({
        socket: outerSocket,
        servername: isIP(targetHost) ? undefined : targetHost,
        rejectUnauthorized
      });
      await waitSocketConnect(innerSocket, 'secureConnect', controller.signal);
      const httpReader = createSocketReader(innerSocket, controller.signal);
      innerSocket.write(
        `GET ${targetPath} HTTP/1.1\r\n` +
        `Host: ${targetHost}\r\n` +
        'Accept: text/plain\r\n' +
        'Accept-Encoding: identity\r\n' +
        'Connection: close\r\n\r\n'
      );
      const headText = (await httpReader.readUntil(Buffer.from('\r\n\r\n'))).toString('latin1');
      const [statusLine, ...headerLines] = headText.split('\r\n');
      if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) throw new Error('trace_http_error');
      const headers = new Map();
      for (const line of headerLines) {
        const colon = line.indexOf(':');
        if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
      }
      let bodyText;
      const transfer = headers.get('transfer-encoding') || '';
      const lengthHeader = headers.get('content-length');
      if (/chunked/i.test(transfer)) {
        bodyText = await readChunkedBody(httpReader);
      } else if (lengthHeader !== undefined) {
        if (!/^\d+$/.test(lengthHeader) || Number(lengthHeader) > maxTraceBodyBytes) throw new Error('invalid_length');
        bodyText = (await httpReader.readExact(Number(lengthHeader))).toString('utf8');
      } else {
        bodyText = (await httpReader.readAllToEnd()).toString('utf8');
      }
      httpReader.detach();
      return { ...parseExitTrace(bodyText), latencyMs: Math.round(performance.now() - started) };
    } catch {
      throw new ManualRenewalError(422, '出口国家检测失败，请检查线路后重试');
    } finally {
      clearTimeout(timer);
      innerSocket?.destroy();
      outerSocket?.destroy();
    }
  };
}

function normalizeCountryCode(value) {
  return String(value || '').trim().toUpperCase();
}

function isUsableIpLibraryItem(item, targetCountry) {
  if (!item || normalizeCountryCode(item.countryCode) !== normalizeCountryCode(targetCountry) ||
      !uuidPattern.test(item.id || '') || typeof item.link !== 'string' || !item.link) return false;
  if (item.mode === 'dynamic') {
    try {
      const parsed = parseBitBrowserProxyInput(item.link, { mode: 'dynamic', protocol: item.protocol || 'auto' });
      const target = new URL(parsed.link);
      return ['http:', 'https:'].includes(target.protocol) && isUsableHost(gatewayHost(target.hostname));
    } catch {
      return false;
    }
  }
  return Boolean(normalizeManualBrowserProxy(String(item.link).replace(sessionPattern, 'session')));
}

function choiceLabel(item) {
  return `IP库 · ${item.name}（${item.endpoint}）`;
}

/**
 * Combine upstream proxy-pool routing with personal IP-library entries matching the plan's country.
 */
export function createManagedManualRoutes({
  upstreamRoutes,
  store,
  probe = createManualProxyExitProbe(),
  extract = extractBitBrowserProxy,
  now = Date.now
}) {
  const latestLocal = new Map();
  const latestSource = new Map();
  const probeSerial = new Map();
  const referenceIps = new Map();

  const forgetLocal = (actorId, entry) => {
    if (latestLocal.get(actorId) !== entry) return;
    latestLocal.delete(actorId);
    clearTimeout(entry?.expiry);
  };
  const stale = () => new ManualRenewalError(409, '该测速结果已失效，请重新测速');

  function readLibraryItems(actor, country) {
    if (!store?.loadBitBrowserProxiesWithLinks || !/^[A-Z]{2}$/.test(country || '')) return [];
    const { items } = store.loadBitBrowserProxiesWithLinks(actor);
    return items.filter(item => isUsableIpLibraryItem(item, country));
  }

  function formatBitChoices(actorId, items, country) {
    const actorCache = referenceIps.get(actorId);
    return items.map(item => {
      const cached = actorCache?.get(item.id);
      const current = cached && cached.countryCode === country &&
        cached.configHash === fingerprint(String(item.link).trim()) ? cached.ip : undefined;
      return {
        id: bitProxyPrefix + item.id,
        name: choiceLabel(item),
        countryCode: country,
        protocol: item.protocol || 'socks5',
        ...(current && { referenceIp: current })
      };
    });
  }

  function issueLocalTicket(actorId, { email, plan, region, item, proxyUrl, protocol, ip, latencyMs, configHash }) {
    const previous = latestLocal.get(actorId);
    if (previous) forgetLocal(actorId, previous);
    const ticket = bitTicketPrefix + randomBytes(32).toString('hex');
    const expiresAt = now() + ticketLifetimeMs;
    const entry = {
      ticket, expiresAt, email, plan, region,
      proxyId: item.id, proxyType: item.kind, configHash, proxyUrl, ip, claimed: false
    };
    entry.expiry = setTimeout(() => forgetLocal(actorId, entry), ticketLifetimeMs).unref();
    latestLocal.set(actorId, entry);
    latestSource.set(actorId, 'bit');
    return {
      ticket,
      expiresAt,
      ip,
      countryCode: region,
      latencyMs,
      name: choiceLabel(item),
      protocol
    };
  }

  async function probeBitItem(actorId, item, targetCountry, timeoutMs) {
    const deadline = now() + timeoutMs;
    const remainingMs = () => Math.max(1, deadline - now());
    const configHash = fingerprint(String(item.link).trim());
    let raw = String(item.link);
    if (item.mode === 'dynamic') {
      const extracted = await extract({ link: raw, protocol: item.protocol || 'auto', signal: AbortSignal.timeout(remainingMs()) });
      raw = extracted.link;
    } else {
      raw = substituteSessionPlaceholder(raw);
    }
    const normalized = normalizeManualBrowserProxy(raw);
    if (!normalized) throw new ManualRenewalError(422, '所选线路测速未通过，请重测或改选线路');
    const measured = await probe(normalized.address, remainingMs());
    if (measured.countryCode !== targetCountry) {
      throw Object.assign(
        new ManualRenewalError(422, `所选线路实测出口为 ${measured.countryCode}，与套餐要求 ${targetCountry} 不符`),
        { countryMismatch: true }
      );
    }
    let actorCache = referenceIps.get(actorId);
    if (!actorCache) {
      actorCache = new Map();
      referenceIps.set(actorId, actorCache);
    }
    actorCache.set(item.id, { ip: measured.ip, countryCode: targetCountry, configHash });
    return {
      item,
      proxyUrl: normalized.address,
      protocol: item.protocol || normalized.protocol,
      ip: measured.ip,
      latencyMs: measured.latencyMs,
      configHash
    };
  }

  async function probeBestBitItems(actorId, items, targetCountry) {
    const deadline = now() + autoProbeDeadlineMs;
    let index = 0;
    const winners = [];
    async function worker() {
      while (index < items.length && now() < deadline) {
        const item = items[index++];
        const remaining = deadline - now();
        if (remaining <= 0) break;
        try {
          const result = await probeBitItem(actorId, item, targetCountry, Math.min(probeTimeoutMs, remaining));
          if (now() <= deadline && result.latencyMs >= 0) winners.push(result);
        } catch {
          // Continue probing remaining IP library candidates.
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(probeConcurrency, items.length) }, worker));
    winners.sort((a, b) => a.latencyMs - b.latencyMs || a.item.id.localeCompare(b.item.id));
    return winners[0] || null;
  }

  function validateBitBinding(binding) {
    if (!binding || typeof binding !== 'object' || binding.source !== 'bit' ||
        typeof binding.planType !== 'string' || !plans.has(binding.planType) ||
        typeof binding.region !== 'string' || !/^[A-Z]{2}$/.test(binding.region) ||
        !uuidPattern.test(binding.proxyId || '') ||
        !isProxyType(binding.proxyType) ||
        binding.labelCountryCode !== binding.region ||
        typeof binding.configHash !== 'string' || !/^[0-9a-f]{64}$/.test(binding.configHash)) {
      throw new ManualRenewalError(400, '窗口的线路绑定资料无效');
    }
  }

  async function verifyBitConfiguration(actor, { plan, region, proxyId, proxyType, configHash }) {
    const current = await upstreamRoutes.options(actor, plan);
    if (current?.plans?.[plan] !== region) {
      throw new ManualRenewalError(409, '套餐地区配置已变更，请重新测速');
    }
    const items = store?.loadBitBrowserProxiesWithLinks ? store.loadBitBrowserProxiesWithLinks(actor).items : [];
    const item = items.find(row => row.id === proxyId);
    if (!item || normalizeCountryCode(item.countryCode) !== normalizeCountryCode(region) || item.kind !== proxyType ||
        fingerprint(String(item.link).trim()) !== configHash) {
      throw new ManualRenewalError(409, '所选 IP 配置已变更，请重新测速');
    }
    return item;
  }

  return {
    async options(actor, plan = '') {
      const data = await upstreamRoutes.options(actor, plan);
      const targetCountry = plan ? data?.plans?.[plan] : '';
      const bitItems = readLibraryItems(actor, targetCountry);
      return {
        ...data,
        choices: [...(data.choices || []), ...formatBitChoices(actor.id, bitItems, targetCountry)]
      };
    },

    async probe(actor, { email, plan, proxyId }) {
      const serial = (probeSerial.get(actor.id) || 0) + 1;
      probeSerial.set(actor.id, serial);
      const previous = latestLocal.get(actor.id);
      if (previous) forgetLocal(actor.id, previous);

      if (poolIdPattern.test(proxyId)) {
        const result = await upstreamRoutes.probe(actor, { email, plan, proxyId });
        if (probeSerial.get(actor.id) !== serial) throw stale();
        latestSource.set(actor.id, 'pool');
        return result;
      }

      if (proxyId.startsWith(bitProxyPrefix)) {
        const uuid = proxyId.slice(bitProxyPrefix.length);
        if (!uuidPattern.test(uuid)) throw new ManualRenewalError(400, '请选择有效的执行线路');
        const { plans } = await upstreamRoutes.options(actor, plan);
        const targetCountry = plans?.[plan];
        if (!/^[A-Z]{2}$/.test(targetCountry || ''))
          throw new ManualRenewalError(400, '请选择已配置执行国家的套餐');
        const item = readLibraryItems(actor, targetCountry).find(row => row.id === uuid);
        if (!item) throw new ManualRenewalError(409, '所选 IP 不存在或国家与当前套餐不匹配，请重新读取线路');
        let result;
        try {
          result = await probeBitItem(actor.id, item, targetCountry, probeTimeoutMs);
        } catch (error) {
          if (error instanceof ManualRenewalError && error.countryMismatch) throw error;
          throw new ManualRenewalError(422, '所选线路测速未通过，请重测或改选线路');
        }
        if (probeSerial.get(actor.id) !== serial) throw stale();
        return issueLocalTicket(actor.id, { email, plan, region: targetCountry, ...result });
      }

      if (proxyId !== 'auto') throw new ManualRenewalError(400, '请选择有效的执行线路');

      const { plans, choices: poolChoices = [] } = await upstreamRoutes.options(actor, plan);
      const targetCountry = plans?.[plan];
      const bitItems = readLibraryItems(actor, targetCountry);

      const [poolAttempt, bitAttempt] = await Promise.allSettled([
        upstreamRoutes.probe(actor, { email, plan, proxyId: 'auto' }),
        bitItems.length ? probeBestBitItems(actor.id, bitItems, targetCountry) : Promise.resolve(null)
      ]);
      if (probeSerial.get(actor.id) !== serial) throw stale();

      const poolWinner = poolAttempt.status === 'fulfilled' ? poolAttempt.value : null;
      const bitWinner = bitAttempt.status === 'fulfilled' ? bitAttempt.value : null;

      if (bitWinner && (!poolWinner || bitWinner.latencyMs < poolWinner.latencyMs)) {
        return issueLocalTicket(actor.id, { email, plan, region: targetCountry, ...bitWinner });
      }
      if (poolWinner) {
        latestSource.set(actor.id, 'pool');
        return poolWinner;
      }
      if (!bitItems.length && poolAttempt.status === 'rejected') throw poolAttempt.reason;
      if (!poolChoices.length && !bitItems.length) {
        throw new ManualRenewalError(422, '没有符合测速条件的线路，请核对代理池及 IP 资料库的国家、启用状态、代理协议及配置。');
      }
      throw new ManualRenewalError(422, '没有测到符合套餐国家的可用出口，请核对线路连通性和出口国家。');
    },

    async consume(actor, { email, plan, ticket }) {
      if (typeof ticket === 'string' && ticket.startsWith(bitTicketPrefix)) {
        const entry = latestLocal.get(actor.id);
        if (latestSource.get(actor.id) !== 'bit' || !entry || entry.claimed ||
            entry.email !== email || entry.plan !== plan || entry.ticket !== ticket) {
          throw stale();
        }
        entry.claimed = true;
        try {
          if (entry.expiresAt <= now()) throw stale();
          await verifyBitConfiguration(actor, {
            plan: entry.plan,
            region: entry.region,
            proxyId: entry.proxyId,
            proxyType: entry.proxyType,
            configHash: entry.configHash
          });
          if (latestSource.get(actor.id) !== 'bit' || entry.expiresAt <= now()) throw stale();
          const { version } = store.loadBitBrowserProxiesWithLinks(actor);
          store.recordBitBrowserProxyAccess?.(entry.proxyId, version, actor);
          return {
            proxyUrl: entry.proxyUrl,
            expectedCountry: entry.region,
            expectedIp: entry.ip,
            routeBinding: {
              source: 'bit',
              planType: plan,
              region: entry.region,
              configVersion: 1,
              proxyId: entry.proxyId,
              proxyType: entry.proxyType,
              labelCountryCode: entry.region,
              configHash: entry.configHash
            }
          };
        } finally {
          forgetLocal(actor.id, entry);
        }
      }
      if (latestSource.get(actor.id) !== 'pool') throw stale();
      return upstreamRoutes.consume(actor, { email, plan, ticket });
    },

    async validate(actor, { routeBinding }) {
      if (routeBinding?.source === 'bit') {
        validateBitBinding(routeBinding);
        await verifyBitConfiguration(actor, {
          plan: routeBinding.planType,
          region: routeBinding.region,
          proxyId: routeBinding.proxyId,
          proxyType: routeBinding.proxyType,
          configHash: routeBinding.configHash
        });
        return { ok: true };
      }
      return upstreamRoutes.validate(actor, { routeBinding });
    }
  };
}
