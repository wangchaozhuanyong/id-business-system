import { writeFileSync } from 'node:fs';
import { createVendureMailboxProvider } from '../server/apple-relay/vendure-provider.mjs';
import { ensureDataDirectories, PATHS, PORTS } from './config.mjs';

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const rawKey = (process.env.ID_VENDURE_API_KEY || (await readStdin())).trim();
if (!rawKey) {
  console.error('请通过环境变量 ID_VENDURE_API_KEY 或标准输入传入 Vendure 邮箱专用 API Key');
  process.exit(1);
}

const port = Number(process.env.ID_LOCAL_VENDURE_GATEWAY_PORT || PORTS.vendureGateway);
const config = {
  adminUrl: `http://127.0.0.1:${port}/admin-api`,
  shopUrl: `http://127.0.0.1:${port}/shop-api`,
  apiKey: rawKey
};

const provider = createVendureMailboxProvider(config);
const accounts = await provider.primaryAccounts();
if (!Array.isArray(accounts)) {
  throw new Error('Vendure 返回的主邮箱列表格式无效');
}

ensureDataDirectories();
writeFileSync(PATHS.appleRelayConfigFile, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({
  ok: true,
  configPath: PATHS.appleRelayConfigFile,
  adminUrl: config.adminUrl,
  shopUrl: config.shopUrl,
  primaryAccountCount: accounts.length,
  primaryEmails: accounts.map((row) => row.email)
}, null, 2));
