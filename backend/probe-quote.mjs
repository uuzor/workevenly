// Quote-intent probe (run twice to check model flakiness). Usage: node backend/probe-quote.mjs
for (const text of ['show me nvidia', 'top gaining stocks']) {
  const r = await fetch('http://127.0.0.1:3001/api/plan', {
    method: 'POST',
    headers: { 'x-g2-key': 'g2-demo-change-me', 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  console.log('Q', JSON.stringify(text), '-> status', r.status, JSON.stringify(await r.json()).slice(0, 300));
}
