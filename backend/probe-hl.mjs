// Hyperliquid testnet read-only probe. Usage: node backend/probe-hl.mjs [address]
import { readFileSync } from 'node:fs';
const API = 'https://api.hyperliquid-testnet.xyz';
const post = async (type, extra = {}) => {
  const r = await fetch(`${API}/info`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, ...extra }),
  });
  return r.json();
};
const meta = await post('meta');
console.log('perps markets:', meta.universe.length, '| BTC:', JSON.stringify(meta.universe.find(a => a.name === 'BTC')));
const px = await post('allMids');
console.log('BTC mid:', px.BTC, '| ETH mid:', px.ETH, '| HYPE mid:', px.HYPE);
const addr = process.argv[2] || '0x6928a7ecc5d322b2aa0be8b07bc1c0bcd9848beb';
const state = await post('clearinghouseState', { user: addr });
console.log('acct:', addr.slice(0, 10) + '... marginSummary:', JSON.stringify(state.marginSummary), '| positions:', (state.assetPositions || []).length);
