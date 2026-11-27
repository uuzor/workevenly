// One-off key validation. Reads backend/.env, prints ONLY statuses + short bodies (never keys).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of readFileSync(join(dir, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2];
}

// 1. Deepgram key check (auth only, no audio): GET /v1/projects
try {
  const r = await fetch('https://api.deepgram.com/v1/projects', {
    headers: { Authorization: `Token ${env.DEEPGRAM_API_KEY}` },
  });
  const t = await r.text();
  console.log('DEEPGRAM status:', r.status, '| body[:200]:', t.slice(0, 200));
} catch (e) {
  console.log('DEEPGRAM error:', String(e).slice(0, 200));
}

// 2. NVIDIA OpenAI-compatible chat: real intent-parse prompt
const sys = 'You parse voice trading queries into JSON: {"type":"quote|movers","asset":string|null}. Reply with ONLY the JSON, no other text.';
for (const model of [env.AI_MODEL, env.AI_MODEL.replace(/^nvidia\//, '')]) {
  try {
    const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.NVIDIA_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: 'show me nvidia' },
        ],
        max_tokens: 60,
        temperature: 0,
      }),
    });
    const t = await r.text();
    console.log('NVIDIA model:', model, '| status:', r.status, '| body[:300]:', t.slice(0, 300));
    if (r.ok) break;
  } catch (e) {
    console.log('NVIDIA model:', model, '| error:', String(e).slice(0, 200));
  }
}
