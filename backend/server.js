// GlanceTrade backend proxy — STT + intent parse + quotes + Bankr execution.
// Zero dependencies (node:http only): smallest audit surface, no supply chain.
// Security model: glasses NEVER hold keys. Backend holds all keys server-side.
// Auth: shared pairing header x-g2-key (LAN-demo grade; see SECURITY.md).
// Money safety: PAPER_MODE=true default; backend margin cap mirrors Bankr $500 limits;
// proposals are single-use + 120s expiring (double-tap cannot double-order).

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// ---------- config ----------
function loadEnv(path) {
  const env = {};
  try {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2];
    }
  } catch { /* defaults below */ }
  return env;
}
const E = { ...loadEnv(join(dirname(fileURLToPath(import.meta.url)), '.env')) };
const CFG = {
  port: Number(E.PORT || 3001),
  pairKey: E.PAIRING_CODE || 'g2-demo-change-me',
  paperMode: (E.PAPER_MODE || 'true').toLowerCase() !== 'false',
  maxMargin: Number(E.MAX_MARGIN_USD || 500),
  defaultLev: Number(E.DEFAULT_LEVERAGE || 5),
  maxLev: Number(E.MAX_LEVERAGE || 10),
  nvidiaKey: E.NVIDIA_API_KEY || '',
  nvidiaModel: (E.AI_MODEL || '').replace(/^nvidia\//, ''),
  deepgramKey: (E.DEEPGRAM_API_KEY || '').replace(/,+$/, ''),
  bankrKey: E.BANKR_API_KEY || '',
  tgToken: E.TELEGRAM_BOT_TOKEN || '',
  tgChat: E.TELEGRAM_CHAT_ID || '',
};
if (CFG.pairKey === 'g2-demo-change-me') console.log('WARN pairing code is default — rotate PAIRING_CODE for shared demos');
if (CFG.paperMode) console.log('INFO PAPER_MODE=true — execute() simulates fills, Bankr untouched');

// ---------- asset allowlist (never trust the LLM: validate everything) ----------
const ASSETS = {
  BTC:  { label: 'BTC',  kind: 'crypto', binance: 'BTCUSDT',  bankr: 'BTC' },
  ETH:  { label: 'ETH',  kind: 'crypto', binance: 'ETHUSDT',  bankr: 'ETH' },
  HYPE: { label: 'HYPE', kind: 'crypto', binance: 'HYPEUSDT', bankr: 'HYPE' },
  SOL:  { label: 'SOL',  kind: 'crypto', binance: 'SOLUSDT',  bankr: 'SOL' },
  NVDA: { label: 'NVDA', kind: 'stock', stooq: 'nvda.us', bankr: 'NVDA' },
  AAPL: { label: 'AAPL', kind: 'stock', stooq: 'aapl.us', bankr: 'AAPL' },
  TSLA: { label: 'TSLA', kind: 'stock', stooq: 'tsla.us', bankr: 'TSLA' },
  MSFT: { label: 'MSFT', kind: 'stock', stooq: 'msft.us', bankr: 'MSFT' },
  AMZN: { label: 'AMZN', kind: 'stock', stooq: 'amzn.us', bankr: 'AMZN' },
  META: { label: 'META', kind: 'stock', stooq: 'meta.us', bankr: 'META' },
  GOOGL:{ label: 'GOOGL',kind: 'stock', stooq: 'googl.us',bankr: 'GOOGL' },
  SPY:  { label: 'SPY',  kind: 'stock', stooq: 'spy.us',  bankr: 'SPY' },
  QQQ:  { label: 'QQQ',  kind: 'stock', stooq: 'qqq.us',  bankr: 'QQQ' },
};
const STOCK_LIST = ['NVDA', 'AAPL', 'TSLA', 'MSFT', 'AMZN', 'META', 'GOOGL', 'SPY', 'QQQ'];

// ---------- tiny helpers ----------
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*', // no cookies/credentials; auth via x-g2-key header
    'Access-Control-Allow-Headers': 'Content-Type, x-g2-key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}
function readBody(req, cap) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > cap) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function fetchTimeout(url, opts = {}, ms = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}
// In-memory sliding-window rate limiter (per IP + route class).
const hits = new Map();
function limited(ip, key, max, windowMs) {
  const now = Date.now();
  const k = `${ip}|${key}`;
  const arr = (hits.get(k) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) return true;
  arr.push(now);
  hits.set(k, arr);
  if (hits.size > 5000) hits.clear();
  return false;
}
// GET cache with TTL (quotes are hot; upstream is free but slowish).
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const data = await fn();
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 200) cache.clear();
  return data;
}

// ---------- Deepgram STT (batch; glasses PCM is push-to-talk, not a stream) ----------
// Raw s16le 16kHz mono -> WAV wrap (44-byte header) -> /v1/listen nova-3.
function wavWrap(pcm, sampleRate = 16000) {
  const n = pcm.length;
  const buf = Buffer.alloc(44 + n);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n, 40);
  Buffer.from(pcm).copy(buf, 44);
  return buf;
}
async function stt(pcmBytes) {
  if (!CFG.deepgramKey) throw new Error('stt not configured');
  const wav = wavWrap(pcmBytes);
  const r = await fetchTimeout('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&language=en', {
    method: 'POST',
    headers: { Authorization: `Token ${CFG.deepgramKey}`, 'Content-Type': 'audio/wav' },
    body: wav,
  }, 25000);
  if (!r.ok) throw new Error(`stt upstream ${r.status}`);
  const j = await r.json();
  const alt = j?.results?.channels?.[0]?.alternatives?.[0];
  return { transcript: (alt?.transcript || '').trim(), confidence: alt?.confidence ?? 0 };
}

// ---------- NVIDIA intent parse (strict JSON, then server-side allowlist) ----------
const PARSE_SYSTEM = `You parse short voice trading commands. Reply with ONLY one JSON object, no other text.
Schema: {"kind":"trade|quote|movers","asset":SYMBOL|null,"side":"long|short|buy|sell"|null,"marginUsd":number|null,"leverage":number|null}
Rules: asset is one of BTC ETH HYPE SOL NVDA AAPL TSLA MSFT AMZN META GOOGL SPY QQQ or null. "show me X / price of X / how is X" -> quote. "top / gainers / movers / rank / best stocks" -> movers. "buy/long/short/place/trade X" -> trade (side required; default leverage null). "close X" -> trade side "sell". marginUsd only if user said a dollar amount. Examples:
"long 0.01 BTC" -> {"kind":"trade","asset":"BTC","side":"long","marginUsd":null,"leverage":null}
"buy five hundred of nvidia" -> {"kind":"trade","asset":"NVDA","side":"buy","marginUsd":500,"leverage":null}
"show me tesla" -> {"kind":"quote","asset":"TSLA","side":null,"marginUsd":null,"leverage":null}
"top gaining stocks" -> {"kind":"movers","asset":null,"side":null,"marginUsd":null,"leverage":null}`;
function extractJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('model: no JSON in reply (retryable)');
  return JSON.parse(m[0]);
}
async function parseIntent(text) {
  if (!CFG.nvidiaKey) throw new Error('parse not configured');
  const clean = String(text || '').slice(0, 500);
  if (!clean.trim()) throw new Error('parse: empty text');
  // Reasoning models are flaky texters: force JSON mode + retry once on
  // abort/empty/non-JSON (transient). Validation below stays authoritative.
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(res => setTimeout(res, 1000));
    let raw = '';
    try {
      const r = await fetchTimeout('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${CFG.nvidiaKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: CFG.nvidiaModel,
          messages: [
            { role: 'system', content: PARSE_SYSTEM },
            { role: 'user', content: clean },
          ],
          max_tokens: 1000, // reasoning trace + answer must both fit; JSON extracted server-side
          temperature: 0,
          response_format: { type: 'json_object' },
        }),
      }, 60000);
      if (!r.ok) throw new Error(`parse upstream ${r.status}`);
      const j = await r.json();
      // Reasoning models may put output in reasoning_content; content may be null.
      const msg = j?.choices?.[0]?.message || {};
      raw = msg.content || msg.reasoning_content || '';
      const p = extractJson(raw);
      if (!['trade', 'quote', 'movers'].includes(p.kind)) throw new Error('parse: bad kind');
      const asset = p.asset ? String(p.asset).toUpperCase() : null;
      if (asset && !ASSETS[asset]) throw new Error('parse: asset not supported');
      const side = p.side ? String(p.side).toLowerCase() : null;
      if (p.kind === 'trade' && !['long', 'short', 'buy', 'sell'].includes(side)) throw new Error('parse: side unclear');
      let margin = p.marginUsd == null ? null : Math.round(Number(p.marginUsd));
      if (margin != null && !(margin > 0 && margin <= CFG.maxMargin)) throw new Error(`parse: margin must be 1-${CFG.maxMargin}`);
      let lev = p.leverage == null ? null : Math.round(Number(p.leverage));
      if (lev != null && !(lev >= 1 && lev <= CFG.maxLev)) throw new Error(`parse: leverage 1-${CFG.maxLev}`);
      return {
        kind: p.kind,
        asset,
        side,
        marginUsd: margin ?? (p.kind === 'trade' ? 100 : null), // explicit default, shown on REVIEW
        leverage: lev ?? (p.kind === 'trade' ? CFG.defaultLev : null),
      };
    } catch (e) {
      // Validation failures ("parse: ...") are deterministic — fail fast, no retry.
      if (e instanceof Error && e.message.startsWith('parse: ')) throw e;
      lastErr = e; // transient (abort, upstream, no-JSON): loop retries once
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('parse failed');
}

// ---------- quotes (public feeds; Bankr stays the execution layer) ----------
async function quoteCrypto(sym) {
  const a = ASSETS[sym];
  const r = await fetchTimeout(`https://api.binance.com/api/v3/ticker/24hr?symbol=${a.binance}`, {}, 15000);
  if (!r.ok) throw new Error(`quote ${sym} upstream ${r.status}`);
  const j = await r.json();
  return { symbol: sym, label: sym, price: Number(j.lastPrice), chg24: Number(j.priceChangePercent), source: 'binance' };
}
// Stooq retired its keyless CSV path (404 even with UA) — stocks come from
// Yahoo v8 chart (keyless with a browser UA; ~15min delayed, fine for a glance).
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
async function yahooMeta(ticker) {
  const r = await fetchTimeout(`https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?interval=1d&range=5d`, {
    headers: { 'User-Agent': UA },
  }, 15000);
  if (!r.ok) throw new Error(`yahoo ${ticker} upstream ${r.status}`);
  const meta = (await r.json())?.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  const prev = Number(meta?.chartPreviousClose ?? meta?.previousClose);
  if (!price || !prev) throw new Error(`yahoo ${ticker} bad payload`);
  return { price, chg: ((price - prev) / prev) * 100 };
}
async function quoteStock(sym) {
  const data = await cached(`yh:${sym}`, 60000, () => yahooMeta(sym));
  return { symbol: sym, label: sym, price: data.price, chg24: data.chg, source: 'yahoo' };
}
async function getQuote(sym) {
  const a = ASSETS[sym];
  if (!a) throw new Error('quote: unsupported symbol');
  return a.kind === 'crypto'
    ? cached(`q:${sym}`, 20000, () => quoteCrypto(sym))
    : quoteStock(sym);
}
async function getMovers() {
  // Per-leg tolerance: one dead feed must not blank the whole screen.
  let crypto = [], stocks = [];
  const errors = [];
  try {
    crypto = await cached('movers:crypto', 60000, async () => {
    const r = await fetchTimeout('https://api.binance.com/api/v3/ticker/24hr', {}, 20000);
    if (!r.ok) throw new Error(`movers upstream ${r.status}`);
    const all = await r.json();
    return all
      .filter(t => typeof t.symbol === 'string' && ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'HYPEUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'LINKUSDT'].includes(t.symbol))
      .sort((x, y) => Number(y.priceChangePercent) - Number(x.priceChangePercent))
      .slice(0, 3)
      .map(t => ({ symbol: t.symbol.replace(/USDT$/, ''), price: Number(t.lastPrice), chg24: Number(t.priceChangePercent) }));
  });
  } catch (e) { errors.push(String(e.message || e).slice(0, 100)); }
  try {
  stocks = await cached('movers:stocks', 60000, async () => {
    const settled = await Promise.allSettled(STOCK_LIST.map(async s => {
      const d = await yahooMeta(s);
      return { symbol: s, price: d.price, chg24: d.chg };
    }));
    const ok = settled.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (!ok.length) throw new Error('movers stocks: all Yahoo legs failed');
    return ok.sort((x, y) => y.chg24 - x.chg24).slice(0, 3);
  });
  } catch (e) { errors.push(String(e.message || e).slice(0, 100)); }
  if (!crypto.length && !stocks.length) throw new Error(errors[0] || 'movers unavailable');
  return { crypto, stocks, errors };
}

// ---------- proposals: single-use + expiring (double-tap cannot double-order) ----------
const proposals = new Map();
function sweepProposals() {
  const now = Date.now();
  for (const [id, p] of proposals) if (p.expiresAt < now || p.consumed) proposals.delete(id);
  if (proposals.size > 500) proposals.clear();
}
function makeTradeProposal(intent, quote) {
  sweepProposals();
  const venue = 'hyperliquid'; // perps for crypto + stocks (HIP-3); spot venues on QUOTE tap-in later
  const notional = intent.marginUsd * intent.leverage;
  const approxQty = quote && quote.price ? (notional / quote.price) : null;
  const p = {
    id: randomUUID(),
    kind: 'trade',
    venue, side: intent.side, asset: intent.asset,
    marginUsd: intent.marginUsd, leverage: intent.leverage,
    priceRef: quote ? quote.price : null,
    summary: `${intent.side.toUpperCase()} $${intent.marginUsd} ${intent.asset} x${intent.leverage} on ${venue}` +
      (approxQty ? ` (~${approxQty.toFixed(approxQty < 1 ? 4 : 2)} @ $${quote.price.toLocaleString()})` : ''),
    createdAt: Date.now(), expiresAt: Date.now() + 120_000, consumed: false,
  };
  proposals.set(p.id, p);
  return p;
}
function bankrPrompt(p) {
  // Built ONLY from validated proposal fields — never from raw transcript.
  const verb = p.side === 'sell' || p.side === 'short' ? (p.side === 'sell' ? 'Short' : 'Short') : 'Long';
  return `${verb} $${p.marginUsd} of ${p.asset} on hyperliquid with ${p.leverage}x`;
}
async function bankrExecute(prompt) {
  const r = await fetchTimeout('https://api.bankr.bot/agent/prompt', {
    method: 'POST',
    headers: { 'X-API-Key': CFG.bankrKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }),
  }, 20000);
  if (r.status === 403) throw new Error('bankr refused (subscription/quota?)');
  if (r.status === 429) throw new Error('bankr rate limited — try later');
  if (!r.ok) throw new Error(`bankr submit ${r.status}`);
  const { jobId } = await r.json();
  if (!jobId) throw new Error('bankr: no job id');
  for (let i = 0; i < 45; i++) { // ~90s; job continues server-side on timeout
    await new Promise(res => setTimeout(res, 2000));
    const s = await fetchTimeout(`https://api.bankr.bot/agent/job/${jobId}`, {
      headers: { 'X-API-Key': CFG.bankrKey },
    }, 15000);
    if (!s.ok) continue;
    const j = await s.json();
    if (j.status === 'completed') return { jobId, response: String(j.response || '').slice(0, 400) };
    if (j.status === 'failed' || j.status === 'cancelled') throw new Error(`bankr job ${j.status}: ${String(j.error || '').slice(0, 200)}`);
  }
  const err = new Error('bankr still working — check later');
  err.jobId = jobId; err.pending = true;
  throw err;
}

// ---------- Telegram (best-effort fill pushes) ----------
async function tgSend(text) {
  if (!CFG.tgToken || !CFG.tgChat) { const e = new Error('telegram not configured'); e.code = 501; throw e; }
  const r = await fetchTimeout(`https://api.telegram.org/bot${CFG.tgToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: CFG.tgChat, text: String(text).slice(0, 1000) }),
  }, 15000);
  if (!r.ok) throw new Error(`telegram ${r.status}`);
  return true;
}

// ---------- router ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://x');
  const ip = req.socket.remoteAddress || '?';
  if (req.method === 'OPTIONS') { send(res, 204, {}); return; }
  try {
    if (limited(ip, 'global', 120, 60_000)) return send(res, 429, { error: 'rate limited' });
    if (req.headers['x-g2-key'] !== CFG.pairKey) return send(res, 401, { error: 'bad pairing key' });

    if (req.method === 'GET' && url.pathname === '/api/health') {
      return send(res, 200, {
        ok: true, paperMode: CFG.paperMode,
        bankr: Boolean(CFG.bankrKey), stt: Boolean(CFG.deepgramKey),
        parse: Boolean(CFG.nvidiaKey), tg: Boolean(CFG.tgToken && CFG.tgChat),
        time: Date.now(),
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/quote') {
      const sym = String(url.searchParams.get('symbol') || '').toUpperCase();
      if (!ASSETS[sym]) return send(res, 400, { error: 'unsupported symbol' });
      if (limited(ip, 'quote', 60, 60_000)) return send(res, 429, { error: 'rate limited' });
      try {
        return send(res, 200, { quote: await getQuote(sym) });
      } catch (e) { return send(res, 502, { error: String(e.message || e).slice(0, 160) }); }
    }

    if (req.method === 'GET' && url.pathname === '/api/movers') {
      if (limited(ip, 'movers', 30, 60_000)) return send(res, 429, { error: 'rate limited' });
      try {
        return send(res, 200, await getMovers());
      } catch (e) { return send(res, 502, { error: String(e.message || e).slice(0, 160) }); }
    }

    if (req.method === 'POST' && url.pathname === '/api/plan') {
      if (limited(ip, 'plan', 30, 60_000)) return send(res, 429, { error: 'rate limited' });
      const body = await readBody(req, 100_000);
      const { text } = JSON.parse(body.toString('utf8') || '{}');
      const intent = await parseIntent(text);
      if (intent.kind === 'trade') {
        let quote = null;
        try { quote = await getQuote(intent.asset); } catch { /* price ref optional */ }
        return send(res, 200, { intent, proposal: makeTradeProposal(intent, quote), quote });
      }
      if (intent.kind === 'quote') {
        try { return send(res, 200, { intent, quote: await getQuote(intent.asset) }); }
        catch (e) { return send(res, 502, { error: String(e.message || e).slice(0, 160) }); }
      }
      try { return send(res, 200, { intent, ...(await getMovers()) }); }
      catch (e) { return send(res, 502, { error: String(e.message || e).slice(0, 160) }); }
    }

    if (req.method === 'POST' && url.pathname === '/api/voice') {
      if (limited(ip, 'voice', 12, 60_000)) return send(res, 429, { error: 'rate limited' });
      // Raw s16le 16kHz mono PCM from glasses (cap ~60s = ~2MB).
      const pcm = await readBody(req, 2_000_000);
      if (pcm.length < 3200) return send(res, 400, { error: 'audio too short' }); // <0.1s
      const { transcript, confidence } = await stt(pcm);
      if (!transcript) return send(res, 200, { transcript: '', intent: null, note: 'empty transcript' });
      const intent = await parseIntent(transcript);
      const out = { transcript, confidence, intent };
      if (intent.kind === 'trade') {
        let quote = null;
        try { quote = await getQuote(intent.asset); } catch { /* optional */ }
        out.proposal = makeTradeProposal(intent, quote);
        out.quote = quote;
      } else if (intent.kind === 'quote') {
        try { out.quote = await getQuote(intent.asset); }
        catch (e) { return send(res, 200, { ...out, error: String(e.message || e).slice(0, 160) }); }
      } else {
        try { Object.assign(out, await getMovers()); }
        catch (e) { return send(res, 200, { ...out, error: String(e.message || e).slice(0, 160) }); }
      }
      return send(res, 200, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/execute') {
      if (limited(ip, 'execute', 6, 60_000)) return send(res, 429, { error: 'rate limited' });
      const body = await readBody(req, 100_000);
      const { proposalId, confirmed } = JSON.parse(body.toString('utf8') || '{}');
      sweepProposals();
      const p = proposals.get(proposalId);
      if (!p || p.consumed || p.expiresAt < Date.now()) {
        proposals.delete(proposalId);
        return send(res, 409, { error: 'proposal expired or already used — say it again' });
      }
      if (confirmed !== true) return send(res, 400, { error: 'not confirmed' });
      p.consumed = true; // consume BEFORE executing: retries can never double-order
      if (CFG.paperMode || !CFG.bankrKey) {
        return send(res, 200, {
          paper: true, summary: p.summary, proposalId: p.id,
          note: CFG.paperMode ? 'PAPER_MODE on' : 'no BANKR_API_KEY — paper fill',
        });
      }
      try {
        const r = await bankrExecute(bankrPrompt(p));
        return send(res, 200, { paper: false, summary: p.summary, jobId: r.jobId, response: r.response });
      } catch (e) {
        if (e.pending) return send(res, 202, { paper: false, pending: true, jobId: e.jobId, summary: p.summary });
        return send(res, 502, { error: String(e.message || e).slice(0, 200) });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/tg') {
      if (limited(ip, 'tg', 20, 60_000)) return send(res, 429, { error: 'rate limited' });
      const body = await readBody(req, 100_000);
      const { text } = JSON.parse(body.toString('utf8') || '{}');
      if (!text) return send(res, 400, { error: 'no text' });
      try { await tgSend(text); return send(res, 200, { ok: true }); }
      catch (e) { return send(res, e.code === 501 ? 501 : 502, { error: String(e.message || e).slice(0, 160) }); }
    }

    return send(res, 404, { error: 'not found' });
  } catch (e) {
    return send(res, 400, { error: String(e.message || e).slice(0, 160) });
  }
});

server.listen(CFG.port, '127.0.0.1', () => {
  console.log(`GlanceTrade backend on 127.0.0.1:${CFG.port} paperMode=${CFG.paperMode} bankr=${Boolean(CFG.bankrKey)}`);
});
