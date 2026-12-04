import { createSourceLimit } from './login-security.mjs';
import { codeReturnEntry } from './recharge-code-returns.mjs';
import { rechargeManualReviewReason, storefrontRechargeCode, storefrontRechargePlan } from '../modules/recharge/vendure/admission.mjs';

export const customerRechargePage = '/recharge/redeem';
export const customerRechargeStatusPath = '/api/recharge/customer/status';
const maximumBytes = 256;

function reply(response, status, payload, headers) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  response.end(JSON.stringify(payload));
}

async function readCode(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '') ||
      Number(request.headers['content-length']) > maximumBytes) return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maximumBytes) { request.resume(); return ''; }
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks));
  if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).length !== 1) return '';
  return storefrontRechargeCode(input.code);
}

function eligiblePlan({ requests = [], partnerReservedCodes = [] } = {}, code) {
  if (partnerReservedCodes.includes(code)) return '';
  const issued = requests.filter(row => row.status === 'issued' && row.codes?.includes(code));
  if (issued.length !== 1 || ['pending', 'returned'].includes(codeReturnEntry(issued[0], code)?.state)) return '';
  return issued[0].plan;
}

export function createCustomerRechargeRead({ readIssued, transport, origin, readSource, clock = Date.now }) {
  const allowSource = createSourceLimit({ maximum: 24, windowMs: 60_000, clock });
  const allowLookup = createSourceLimit({ maximum: 120, windowMs: 60_000, clock });
  return async (request, response) => {
    if (request.method !== 'POST') return reply(response, 405, { error: 'method' }, { Allow: 'POST' });
    if (request.url !== customerRechargeStatusPath || request.headers.origin !== origin ||
        (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin'))
      return reply(response, 403, { error: 'forbidden' });
    const source = readSource(request);
    if (!source) return reply(response, 403, { error: 'forbidden' });
    if (!allowSource(source)) return reply(response, 429, { error: 'rate_limited' }, { 'Retry-After': '60' });
    const code = await readCode(request).catch(() => '');
    if (!code) return reply(response, 400, { error: 'invalid_code' });
    try {
      const plan = eligiblePlan(await readIssued(), code);
      if (!storefrontRechargePlan(plan)) return reply(response, 404, { error: 'invalid_code' });
      if (!allowLookup('lookup')) return reply(response, 429, { error: 'rate_limited' }, { 'Retry-After': '60' });
      const result = await transport.verifyStorefrontCode(code, source);
      if (!result || result.status === 'disabled' || eligiblePlan(await readIssued(), code) !== plan)
        return reply(response, 404, { error: 'invalid_code' });
      if (result.plan !== storefrontRechargePlan(plan) || !['available', 'reserved', 'used'].includes(result.status))
        throw new Error('Unexpected recharge status');
      const status = result.status === 'reserved' && result.reason === rechargeManualReviewReason ? 'review' : result.status;
      return reply(response, 200, { plan, status });
    } catch {
      return reply(response, 503, { error: 'unavailable' });
    }
  };
}
