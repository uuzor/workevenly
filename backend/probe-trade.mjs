// Single trade-intent probe. Usage: node backend/probe-trade.mjs
const r = await fetch('http://127.0.0.1:3001/api/plan', {
  method: 'POST',
  headers: { 'x-g2-key': 'g2-demo-change-me', 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'long 100 dollars of bitcoin with 5x' }),
});
console.log('status', r.status, JSON.stringify(await r.json()).slice(0, 400));
