// Backend end-to-end check (text paths; audio path needs a mic).
// Usage: node backend/e2e-check.mjs
const B = 'http://127.0.0.1:3001';
const H = { 'x-g2-key': 'g2-demo-change-me', 'Content-Type': 'application/json' };
const show = (name, o) => console.log('--- ' + name + ':', JSON.stringify(o).slice(0, 500));

let r = await fetch(B + '/api/health');
show('health-no-key(status ' + r.status + ')', await r.json());

r = await fetch(B + '/api/health', { headers: { 'x-g2-key': 'g2-demo-change-me' } });
show('health', await r.json());

r = await fetch(B + '/api/quote?symbol=NVDA', { headers: H });
show('quote NVDA', await r.json());

r = await fetch(B + '/api/movers', { headers: H });
const movers = await r.json();
show('movers', movers);

r = await fetch(B + '/api/plan', { method: 'POST', headers: H, body: JSON.stringify({ text: 'show me nvidia' }) });
show('plan quote-intent', await r.json());

r = await fetch(B + '/api/plan', { method: 'POST', headers: H, body: JSON.stringify({ text: 'long 100 dollars of bitcoin with 5x' }) });
const plan = await r.json();
show('plan trade-intent', plan);

if (plan.proposal) {
  r = await fetch(B + '/api/execute', { method: 'POST', headers: H, body: JSON.stringify({ proposalId: plan.proposal.id, confirmed: true }) });
  show('execute paper', await r.json());
  r = await fetch(B + '/api/execute', { method: 'POST', headers: H, body: JSON.stringify({ proposalId: plan.proposal.id, confirmed: true }) });
  show('execute replay (expect 409)', { status: r.status, ...(await r.json()) });
}

r = await fetch(B + '/api/tg', { method: 'POST', headers: H, body: JSON.stringify({ text: 'e2e ping' }) });
show('tg no-token (expect 501)', { status: r.status, ...(await r.json()) });
