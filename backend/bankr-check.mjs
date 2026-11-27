// Bankr key verification — READ-ONLY calls, never trades.
// Usage: node backend/bankr-check.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of readFileSync(join(dir, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2];
}
const H = { 'X-API-Key': env.BANKR_API_KEY };
const get = async (p) => {
  const r = await fetch(`https://api.bankr.bot${p}`, { headers: H });
  const t = await r.text();
  console.log(p, '-> status', r.status, t.slice(0, 600));
};
await get('/wallet/me');
await get('/wallet/portfolio');
