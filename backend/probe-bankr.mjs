// Bankr Agent API wiring check — READ-ONLY prompt, never trades.
// Expect 403 subscription_required (no Club/Max Mode) or 202 with jobId.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of readFileSync(join(dir, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2];
}
const r = await fetch('https://api.bankr.bot/agent/prompt', {
  method: 'POST',
  headers: { 'X-API-Key': env.BANKR_API_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ prompt: 'What is the price of ETH? Reply in one short sentence.' }),
});
console.log('submit status:', r.status);
console.log(JSON.stringify(await r.json()).slice(0, 400));
