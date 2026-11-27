import {
  waitForEvenAppBridge,
  TextContainerProperty,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerUpgrade,
  OsEventTypeList,
  AudioInputSource,
} from '@evenrealities/even_hub_sdk'

// GlanceTrade G2 — Aura watchos-trading-80 IA on Even green-line, live backend.
// Voice: hold temple (LONG_PRESS 9) = talk, release (10) = send PCM -> /api/voice
// (STT+parse+proposal in ONE round trip). Tap YES on REVIEW = /api/execute.
// Proposals are single-use + expiring: double-tap can never double-order.
// NOTE: BACKEND + G2KEY are LAN-demo grade (see backend/SECURITY.md). No real keys here.
//
// Layout: TWO panes — left (flow, event capture) + right (boxed context).
// Two bordered text containers with absolute pixel boxes, so columns are exact
// despite the proportional firmware font. Right pane is always short + static.
//
// Marker language: ● live/on  ○ pending/demo/off  ★ done  ■ armed  > action  ▲▼ move

const BACKEND = 'http://127.0.0.1:3001'
const G2KEY = 'g2-demo-change-me' // must match backend/.env PAIRING_CODE

type Screen = 'WATCHLIST' | 'DETAIL' | 'TICKET' | 'REVIEW' | 'QUOTE' | 'MOVERS' | 'ALERT' | 'TELEGRAM' | 'FILLED' | 'ERROR' | 'MAP'
const ORDER: Screen[] = ['WATCHLIST', 'DETAIL', 'ALERT', 'TICKET', 'REVIEW', 'QUOTE', 'MOVERS', 'TELEGRAM', 'FILLED']

interface Proposal { id: string; summary: string; side: string; asset: string; marginUsd: number; leverage: number; venue: string }
interface QuoteView { symbol: string; price: number; chg24: number; source: string }
interface Mover { symbol: string; price: number; chg24: number }

let screen: Screen = 'WATCHLIST'
let btc = 97412, eth = 3418, hype = 28.44
let btcChg = 0.8, ethChg = 1.2, hypeChg = -0.6
let port = 12480.22, portChg = 2.4
let sesHi = 98100, sesLo = 95200 // session Hi/Lo, tracked live from ticks
let marginUsd = 100
let voiceText: string | null = null
let orderStatus = 'IDLE'
let proposal: Proposal | null = null
let quoteView: QuoteView | null = null
let moversView: { crypto: Mover[]; stocks: Mover[] } | null = null
let lastFill: { summary: string; price: number | null; paper: boolean; fee: number | null } | null = null
let lastError = ''
let backendDown = false
let paperMode = true // from /api/health; shown honestly on REVIEW
let tgReady = false // from /api/health; TELEGRAM screen only exists when true
let tgState: 'idle' | 'sent' | 'failed' = 'idle'
let mapIdx = 0 // cursor on the MAP jump screen
let spark = [2, 3, 4, 3, 5, 6, 7, 8]
const MARGIN_MIN = 25, MARGIN_MAX = 500
const PRESETS = [25, 50, 100, 200, 500]
function nearestPresetIdx(m: number): number {
  let bi = 0;
  PRESETS.forEach((p, i) => { if (Math.abs(p - m) < Math.abs(PRESETS[bi] - m)) bi = i; });
  return bi;
}

const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']
const sparkStr = () => spark.map(v => BLOCKS[Math.max(0, Math.min(7, v - 1))]).join('')
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: n < 100 ? 2 : 0 })
const arrow = (c: number) => (c >= 0 ? '▲' : '▼')
const pct = (c: number) => `${arrow(c)}${Math.abs(c).toFixed(1)}%`

// ---------- backend API (x-g2-key pairing header, 20s caps) ----------
async function api(path: string, init?: RequestInit, ms = 20000): Promise<unknown> {
  const r = await fetch(`${BACKEND}${path}`, {
    ...init,
    headers: { 'x-g2-key': G2KEY, ...(init?.headers || {}) },
    signal: AbortSignal.timeout(ms),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(String((j as { error?: string }).error || `backend ${r.status}`).slice(0, 140));
  return j;
}
const getJSON = (p: string) => api(p) as Promise<Record<string, never>>;
const postJSON = (p: string, body: unknown, ms = 20000) =>
  api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, ms) as Promise<Record<string, never>>;
function postPCM(pcm: Uint8Array, ms = 110000): Promise<Record<string, never>> {
  // Fresh ArrayBuffer copy: exact bytes, and a BodyInit lib.dom accepts.
  const copy = new Uint8Array(pcm);
  return api('/api/voice', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: copy.buffer }, ms) as Promise<Record<string, never>>;
}
// Raw backend errors are for logs; users get plain words.
function friendlyError(m: string): string {
  const t = m.toLowerCase();
  if (t.includes('mic') || t.includes('audio')) return 'mic silent — hold temple firmly';
  if (t.includes('too short')) return 'too short — hold longer';
  if (t.includes('no json') || t.includes('understand') || t.includes('no plan') || t.includes('empty transcript')) return "didn't catch that — retry";
  if (t.includes('expired') || t.includes('already used')) return 'order expired — say it again';
  if (t.includes('not configured')) return 'feature off — backend key?';
  if (t.includes('unreachable') || t.includes('failed to fetch') || t.includes('network') || t.includes('backend') || t.includes('enotfound')) return 'no link — is backend up?';
  if (t.includes('timed out') || t.includes('timeout') || t.includes('aborted')) return 'too slow — retry';
  if (t.includes('rate limit')) return 'busy — wait, retry';
  if (t.includes('unsupported symbol') || t.includes('not supported')) return 'unknown asset — try BTC/NVDA';
  return m.slice(0, 60);
}
function showError(msg: string) {
  console.log('ERR', msg);
  lastError = String(msg).slice(0, 160);
  screen = 'ERROR';
  render(true);
}

// ---------- persisted UI state (bridge localStorage; proposals never persist: they expire) ----------
async function restoreState() {
  try {
    const raw = await bridge.getLocalStorage('glance');
    if (!raw) return;
    const r = JSON.parse(raw) as { screen?: Screen; marginUsd?: number; btc?: number; port?: number };
    if (r.screen && (ORDER as string[]).includes(r.screen)) screen = r.screen;
    if (typeof r.marginUsd === 'number') marginUsd = Math.min(MARGIN_MAX, Math.max(MARGIN_MIN, r.marginUsd));
    if (typeof r.btc === 'number') btc = r.btc;
    if (typeof r.port === 'number') port = r.port;
  } catch { /* fresh start */ }
}
function flushState() {
  void bridge.setLocalStorage('glance', JSON.stringify({ screen, marginUsd, btc, port }));
}

// ---------- two-pane content: { left: flow, right: boxed context } ----------
// Left pane ≈350px inner (~30 chars/line, keep ≤10 lines). Right pane ≈190px
// inner (~16 chars/line, keep ≤8 lines). Short lines never wrap/scroll.
interface Panes { left: string; right: string }
function contentFor(s: Screen): Panes {
  switch (s) {
    case 'WATCHLIST': {
      const left = [
        backendDown ? 'PORTFOLIO ○ OFFLINE' : (paperMode ? 'PORTFOLIO ● PAPER' : 'PORTFOLIO ● LIVE'),
        `$${fmt(port)}  ${pct(portChg)} today`,
        sparkStr(),
        '─'.repeat(17),
        `BTC $${fmt(btc)} ${pct(btcChg)} >`,
        `ETH $${fmt(eth)} ${pct(ethChg)}`,
        `HYPE $${fmt(hype).slice(0, 8)} ${pct(hypeChg)}`,
        'ex "show me NVDA"',
        'tap=BTC up=map',
        'hold=talk dbl=exit',
      ].join('\n');
      const right = [
        '■ SESSION',
        `PnL +$${fmt(port - 12190)}`,
        `margin $${marginUsd}`,
        `mode ${paperMode ? 'PAPER' : 'LIVE'}`,
        `link ${backendDown ? '○ DOWN' : '● UP'}`,
        '',
        'tap = trade',
        'up = map',
      ].join('\n');
      return { left, right };
    }
    case 'MAP': {
      const list = mapList();
      if (mapIdx >= list.length) mapIdx = Math.max(0, list.length - 1);
      const left = [`MAP ${list.length} pages`, ...list.map((s, i) => `${i === mapIdx ? '>' : ' '} ${s}`)];
      while (left.length < 10) left.push('');
      const right = [
        '■ JUMP',
        'up/dn move',
        'tap = go',
        'dbl = back',
        '',
        `${list.length ? mapIdx + 1 : 0}/${list.length || 1}`,
        '',
        '',
      ].join('\n');
      return { left: left.join('\n'), right };
    }
    case 'DETAIL': {
      const left = [
        'BITCOIN ○ DEMO',
        `$${fmt(btc)} ${pct(btcChg)}`,
        `Hi $${fmt(sesHi)} session`,
        `Lo $${fmt(sesLo)} session`,
        '─'.repeat(17),
        'tap=buy dbl=back',
        '',
        '',
      ].join('\n');
      const right = [
        '■ TRADE',
        'tap = buy BTC',
        'hold = ask AI',
        'dbl = back',
        '',
        'buy uses $ margin',
        'x5 fixed',
        '',
      ].join('\n');
      return { left, right };
    }
    case 'TICKET': {
      const ti = nearestPresetIdx(marginUsd);
      const cm = PRESETS[ti];
      const cnot = cm * 5;
      const left = [
        'BUY BTC x5 ○',
        'pick margin:',
        ...PRESETS.map((p, i) => `${i === ti ? '>' : ' '} $${p}`),
        'tap=plan dbl=back',
      ].join('\n');
      const right = [
        '■ SUMMARY',
        `margin $${cm}`,
        `controls $${fmt(cnot)}`,
        `fee ~$${(cnot * 0.00145).toFixed(2)}`,
        '',
        'up/dn = move',
        'tap = plan',
        'dbl = back',
      ].join('\n');
      return { left, right };
    }
    case 'REVIEW': {
      if (!proposal) {
        return {
          left: [
            'REVIEW ● VOICE',
            voiceText ? `"${voiceText.slice(0, 30)}"` : 'hold temple,',
            'speak, release',
            'ex "long $100"',
            '',
            orderStatus === 'LISTENING' ? '● listening...' : 'hold=talk',
            orderStatus === 'LISTENING' ? '' : 'dbl=back',
          ].join('\n'),
          right: [
            '■ HOW',
            '1 hold tmp',
            '2 speak',
            '3 release',
            '4 tap YES',
            '',
            'dbl cancels',
            '',
          ].join('\n'),
        };
      }
      return {
        left: [
          'REVIEW ● VOICE',
          `"${(voiceText || '').slice(0, 30)}"`,
          `> ${proposal.side.toUpperCase()} $${proposal.marginUsd} ${proposal.asset} x${proposal.leverage}`,
          `  ${proposal.venue}`,
          `  isolated mkt ${paperMode ? '● PAPER' : '● LIVE'}`,
          `  fee ~$${(proposal.marginUsd * proposal.leverage * 0.00145).toFixed(2)}`,
          'tap=YES dbl=back',
          '',
        ].join('\n'),
        right: [
          '■ CONFIRM?',
          'tap = YES',
          'dbl = back',
          `prop ${paperMode ? 'paper' : 'LIVE'}`,
          '',
          '1 use only',
          'expires 2:00',
          '',
        ].join('\n'),
      };
    }
    case 'QUOTE': {
      if (!quoteView) return { left: 'QUOTE\nno data\ntap=list', right: '■ QUOTE\n○ empty\n\nswipe on' };
      return {
        left: [
          `${quoteView.symbol} ● ${quoteView.source.toUpperCase()}`,
          `$${fmt(quoteView.price)}`,
          `${pct(quoteView.chg24)} 24h`,
          'ref — not advice',
          '',
          '> tap=buy $100',
          'dbl=back',
          'hold=talk',
        ].join('\n'),
        right: [
          '■ ACTIONS',
          'tap buy $100',
          'x5 hyperliq',
          'dbl back',
          '',
          'hold = ask',
          'more',
          '',
        ].join('\n'),
      };
    }
    case 'MOVERS': {
      const c = moversView?.crypto || [];
      const st = moversView?.stocks || [];
      const row = (m?: Mover) => (m ? `${m.symbol} ${pct(m.chg24)}` : '—');
      return {
        left: [
          'CRYPTO ● live',
          `● ${row(c[0])}`,
          `  $${fmt(c[0]?.price ?? 0)}`,
          `● ${row(c[1])}`,
          `  $${fmt(c[1]?.price ?? 0)}`,
          `● ${row(c[2])}`,
          `  $${fmt(c[2]?.price ?? 0)}`,
          'tap=list',
        ].join('\n'),
        right: [
          'STOCKS ○ day',
          `○ ${row(st[0])}`,
          `  $${fmt(st[0]?.price ?? 0)}`,
          `○ ${row(st[1])}`,
          `  $${fmt(st[1]?.price ?? 0)}`,
          'tap=list',
          '',
          '●cry ○stk',
        ].join('\n'),
      };
    }
    case 'ALERT': {
      return {
        left: [
          '■ ALERT BTC now',
          'BTC > $97,500',
          `now $${fmt(btc)} ▲1.1%`,
          'vol +180%',
          'funding +0.01%',
          '',
          '> YES long $100 x5',
          '  PAPER dbl=back',
        ].join('\n'),
        right: [
          '■ 1-TAP',
          'YES fills',
          'at market',
          'isolated ● paper',
          '',
          'NO = dbl',
          'back = dbl',
          '',
        ].join('\n'),
      };
    }
    case 'TELEGRAM': {
      const left = [
        tgReady ? 'TELEGRAM ● ON' : 'TELEGRAM ○ OFF',
        lastFill ? `last: ${lastFill.summary.slice(0, 26)}` : 'no fills yet',
        'trade first →',
        'push here',
        '',
        !lastFill ? '> tap=list' : (tgState === 'sent' ? '★ sent' : (tgState === 'failed' ? '○ failed' : '> tap=push')),
        !lastFill ? '' : 'dbl=back',
        '',
      ].join('\n');
      const right = [
        '■ PUSH',
        'sends last',
        'fill to TG',
        'needs token',
        tgReady ? '● ready' : '○ off',
        '',
        'dbl=back',
        '',
      ].join('\n');
      return { left, right };
    }
    case 'FILLED': {
      const f = lastFill;
      const left = [
        `FILLED ★ ${f && !f.paper ? 'LIVE' : 'PAPER'}`,
        f ? f.summary.slice(0, 32) : 'order done',
        f?.price ? `@ $${fmt(f.price)} ref` : 'ref on backend',
        f?.fee != null ? `fee ~$${f.fee.toFixed(2)}` : '',
        '',
        'dbl=back to list',
        '',
        '',
        '',
      ].join('\n');
      const right = [
        '★ DONE',
        f?.paper ? 'paper fill' : 'live fill',
        'no custody',
        'keys srv',
        '',
        '★ nice',
        'dbl=back',
        '',
      ].join('\n');
      return { left, right };
    }
    case 'ERROR': {
      return {
        left: [
          '○ HOLD ON — hiccup',
          friendlyError(lastError).slice(0, 60),
          '',
          'check backend :3001',
          '',
          'tap=list dbl=back',
          '',
          '',
        ].join('\n'),
        right: [
          '■ FIXES',
          '1 backend up?',
          '2 key set?',
          '3 retry tap',
          '',
          'err in log',
          '',
          '',
        ].join('\n'),
      };
    }
  }
}

const bridge = await waitForEvenAppBridge();

await restoreState();

// Two panes: left flow (captures input) + right boxed context.
const baseLeft = {
  xPosition: 0, yPosition: 0, width: 362, height: 288,
  borderWidth: 1, borderColor: 9, paddingLength: 5,
  containerID: 1, containerName: 'left',
  isEventCapture: 1,
};
const baseRight = {
  xPosition: 366, yPosition: 0, width: 210, height: 288,
  borderWidth: 1, borderColor: 9, paddingLength: 4,
  containerID: 2, containerName: 'right',
  isEventCapture: 0,
};

const result = await bridge.createStartUpPageContainer(
  new CreateStartUpPageContainer({
    containerTotalNum: 2,
    textObject: (() => {
      const p = contentFor(screen);
      return [
        new TextContainerProperty({ ...baseLeft, content: p.left }),
        new TextContainerProperty({ ...baseRight, content: p.right }),
      ];
    })(),
  }),
);
console.log('APP_READY createStartUpPageContainer:', result === 0 ? 'success' : `failed(${result})`);
// Backend reachability at boot (non-fatal; actions surface errors honestly).
getJSON('/api/health').then(
  h => {
    paperMode = (h.paperMode as boolean) !== false;
    tgReady = Boolean((h as Record<string, unknown>).tg);
    console.log('BACKEND', JSON.stringify(h).slice(0, 160));
  },
  () => { backendDown = true; console.log('BACKEND unreachable (start backend/server.js :3001)'); },
);

// Serialized bridge queue — ticks, taps and mic callbacks share one chain.
let bridgeChain: Promise<unknown> = Promise.resolve();
function render(layoutChange: boolean): void {
  bridgeChain = bridgeChain
    .then(async () => {
      const p = contentFor(screen);
      if (layoutChange) {
        await bridge.rebuildPageContainer(
          new RebuildPageContainer({
            containerTotalNum: 2,
            textObject: [
              new TextContainerProperty({ ...baseLeft, content: p.left }),
              new TextContainerProperty({ ...baseRight, content: p.right }),
            ],
          }),
        );
      } else {
        await bridge.textContainerUpgrade(
          new TextContainerUpgrade({ containerID: 1, containerName: 'left', content: p.left, contentOffset: 0, contentLength: 0 }),
        );
        await bridge.textContainerUpgrade(
          new TextContainerUpgrade({ containerID: 2, containerName: 'right', content: p.right, contentOffset: 0, contentLength: 0 }),
        );
      }
      console.log(`SCREEN=${screen} BTc=${Math.round(btc)} MARGIN=${marginUsd}`);
    })
    .catch(err => console.log('RENDER_ERR', err));
}

// ---------- navigation: true back-stack, swipe skips empty screens ----------
let hist: Screen[] = [];
function go(next: Screen) {
  if (next === screen) { render(true); return; }
  if (next === 'WATCHLIST') hist = [];
  else { hist.push(screen); if (hist.length > 12) hist.shift(); }
  if (next !== 'TELEGRAM') tgState = 'idle';
  screen = next;
  render(true);
}
function back() {
  const prev = hist.pop();
  screen = (prev && prev !== screen) ? prev : 'WATCHLIST';
  if (screen === 'WATCHLIST') hist = [];
  render(true);
}
function available(s: Screen): boolean {
  if (s === 'QUOTE') return !!quoteView;
  if (s === 'MOVERS') return !!(moversView && (moversView.crypto.length || moversView.stocks.length));
  if (s === 'FILLED') return !!lastFill;
  if (s === 'TELEGRAM') return tgReady;
  return true;
}
function mapList(): Screen[] { return ORDER.filter(available); } // jump targets; empties excluded
function step(d: 1 | -1) {
  let j = ORDER.indexOf(screen) + d;
  while (j >= 0 && j < ORDER.length && !available(ORDER[j])) j += d;
  if (j >= 0 && j < ORDER.length) go(ORDER[j]);
}

// ---------- hold-to-talk: LONG_PRESS 9 = talk, RELEASE 10 = send ----------
let capturing = false;
let chunks: Uint8Array[] = [];
let capTimer: ReturnType<typeof setTimeout> | null = null;

async function startCapture() {
  if (capturing) return;
  capturing = true;
  chunks = [];
  voiceText = null;
  proposal = null;
  orderStatus = 'LISTENING';
  go('REVIEW');
  let ok = false;
  try { ok = await bridge.audioControl(true, AudioInputSource.Glasses); } catch { ok = false; }
  if (!ok) {
    capturing = false;
    showError('mic start failed');
    return;
  }
  console.log('MIC_ON glasses 16kHz PCM');
  capTimer = setTimeout(() => { void finishCapture(); }, 8000); // 8s max utterance
}
async function finishCapture() {
  if (!capturing) return;
  capturing = false;
  if (capTimer) { clearTimeout(capTimer); capTimer = null; }
  try { await bridge.audioControl(false); } catch { /* already closed */ }
  console.log('MIC_OFF chunks=', chunks.length);
  if (chunks.length === 0) { showError('no audio — mic unavailable?'); return; }
  let len = 0;
  for (const c of chunks) len += c.length;
  const pcm = new Uint8Array(len);
  let o = 0;
  for (const c of chunks) { pcm.set(c, o); o += c.length; }
  chunks = [];
  if (len < 6400) { showError('too short — hold longer'); return; } // <0.2s
  orderStatus = 'THINKING';
  render(false);
  try {
    const res = await postPCM(pcm);
    handleVoiceResult(res);
  } catch (e) {
    showError(`voice ${e instanceof Error ? e.message : String(e)}`);
  }
}
function handleVoiceResult(res: Record<string, never>) {
  voiceText = String((res.transcript as string) || '(empty)');
  const intent = (res.intent || {}) as { kind?: string; asset?: string };
  console.log('VOICE', JSON.stringify({ t: voiceText.slice(0, 60), intent }));
  if (intent.kind === 'trade' && (res.proposal as Proposal)) {
    proposal = res.proposal as Proposal;
    orderStatus = 'REVIEW';
    go('REVIEW');
  } else if (intent.kind === 'quote' && (res.quote as QuoteView)) {
    quoteView = res.quote as QuoteView;
    orderStatus = 'IDLE';
    go('QUOTE');
  } else if (intent.kind === 'movers') {
    moversView = { crypto: (res.crypto as Mover[]) || [], stocks: (res.stocks as Mover[]) || [] };
    orderStatus = 'IDLE';
    go('MOVERS');
  } else {
    showError(String((res.error as string) || 'could not understand'));
  }
}

async function planText(text: string): Promise<boolean> {
  try {
    const res = await postJSON('/api/plan', { text }, 110000);
    const intent = (res.intent || {}) as { kind?: string; asset?: string };
    if (intent.kind === 'trade' && (res.proposal as Proposal)) {
      proposal = res.proposal as Proposal;
      voiceText = text;
      orderStatus = 'REVIEW';
      go('REVIEW');
      return true;
    }
    if (intent.kind === 'quote' && (res.quote as QuoteView)) {
      quoteView = res.quote as QuoteView;
      go('QUOTE');
      return true;
    }
    if (intent.kind === 'movers') {
      moversView = { crypto: (res.crypto as Mover[]) || [], stocks: (res.stocks as Mover[]) || [] };
      go('MOVERS');
      return true;
    }
    showError(String((res.error as string) || 'no plan'));
    return false;
  } catch (e) {
    showError(`plan ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

async function executeProposal() {
  if (!proposal) return;
  const p = proposal;
  const id = p.id;
  orderStatus = 'SENDING';
  go('FILLED');
  console.log('EXECUTE proposal', id);
  try {
    const res = await postJSON('/api/execute', { proposalId: id, confirmed: true }, 120000);
    proposal = null;
    const paper = (res.paper as boolean) !== false;
    const fee = Math.round(p.marginUsd * p.leverage * 0.00145 * 100) / 100; // taker 0.045% + builder 0.1%
    if ((res.pending as boolean)) {
      lastFill = { summary: `${p.side.toUpperCase()} $${p.marginUsd} ${p.asset} x${p.leverage}`, price: null, paper, fee };
      voiceText = null;
    } else {
      const price = p.asset === 'BTC' ? btc : (quoteView?.symbol === p.asset ? quoteView.price : null);
      lastFill = { summary: `${p.side.toUpperCase()} $${p.marginUsd} ${p.asset} x${p.leverage}`, price, paper, fee };
    }
    render(false);
    console.log('EXEC_RESULT', JSON.stringify(res).slice(0, 200));
    // Best-effort Telegram push (silent until a token is set).
    if (lastFill) postJSON('/api/tg', { text: `GlanceTrade fill: ${lastFill.summary}` }).catch(() => {});
  } catch (e) {
    proposal = null;
    showError(`execute ${e instanceof Error ? e.message : String(e)}`);
  }
}

function eventTypeOf(e?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!e) return null;
  return e.eventType ?? OsEventTypeList.CLICK_EVENT;
}

const unsubscribe = bridge.onEvenHubEvent(event => {
  // Mic PCM frames (buffered while holding).
  const audio = event.audioEvent as { audioPcm?: Uint8Array } | undefined;
  if (audio?.audioPcm && capturing) {
    chunks.push(audio.audioPcm);
    if (chunks.length >= 60) void finishCapture(); // ~6s safety cap
    return;
  }

  const sys = eventTypeOf(event.sysEvent);
  const txt = eventTypeOf(event.textEvent);

  // Hold-to-talk pair (SDK 0.0.14+, sysEvent).
  if (sys === OsEventTypeList.LONG_PRESS_EVENT) { void startCapture(); return; }
  if (sys === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) { void finishCapture(); return; }

  if (sys === OsEventTypeList.DOUBLE_CLICK_EVENT || txt === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    if (screen === 'WATCHLIST') {
      void bridge.shutDownPageContainer(1);
      return;
    }
    if (screen === 'REVIEW') {
      voiceText = null;
      proposal = null;
      orderStatus = 'IDLE';
    }
    back();
    return;
  }

  // TICKET owns up/down as a preset cursor (like MAP). Tap plans, dbl always exits.
  if (screen === 'TICKET' && (txt === OsEventTypeList.SCROLL_TOP_EVENT || txt === OsEventTypeList.SCROLL_BOTTOM_EVENT)) {
    const d = txt === OsEventTypeList.SCROLL_TOP_EVENT ? -1 : 1;
    const i = nearestPresetIdx(marginUsd);
    marginUsd = PRESETS[Math.min(PRESETS.length - 1, Math.max(0, i + d))];
    render(false);
    return;
  }
  // MAP owns up/down as a cursor (same pattern).
  if (screen === 'MAP' && (txt === OsEventTypeList.SCROLL_TOP_EVENT || txt === OsEventTypeList.SCROLL_BOTTOM_EVENT)) {
    const l = mapList();
    if (l.length) mapIdx = (mapIdx + (txt === OsEventTypeList.SCROLL_BOTTOM_EVENT ? 1 : -1) + l.length) % l.length;
    render(false);
    return;
  }
  if (txt === OsEventTypeList.SCROLL_TOP_EVENT) {
    if (screen === 'WATCHLIST') { mapIdx = 0; go('MAP'); return; } // swipe-up on home = map
    step(-1); return;
  }
  if (txt === OsEventTypeList.SCROLL_BOTTOM_EVENT) { step(1); return; }

  if (sys === OsEventTypeList.CLICK_EVENT) {
    if (screen === 'WATCHLIST') go('DETAIL');
    else if (screen === 'DETAIL') go('TICKET');
    else if (screen === 'TICKET') {
      marginUsd = PRESETS[nearestPresetIdx(marginUsd)]; // snap cursor value
      voiceText = null;
      proposal = null;
      orderStatus = 'IDLE';
      void planText(`long $${marginUsd} of BTC on hyperliquid with 5x`);
    }
    else if (screen === 'REVIEW') {
      if (!proposal) { void startCapture(); } // tap = talk fallback when long-press unavailable
      else void executeProposal();
    }
    else if (screen === 'QUOTE' && quoteView) {
      void planText(`long $100 of ${quoteView.symbol} on hyperliquid with 5x`);
    }
    else if (screen === 'MAP') {
      const dest = mapList()[mapIdx];
      if (dest) go(dest);
    }
    else if (screen === 'MOVERS' || screen === 'FILLED') go('WATCHLIST');
    else if (screen === 'ERROR') go('WATCHLIST');
    else if (screen === 'ALERT') {
      voiceText = 'alert breakout BTC';
      proposal = null;
      orderStatus = 'SENDING';
      go('FILLED');
      postJSON('/api/plan', { text: 'long $100 of BTC on hyperliquid with 5x' }, 110000).then(
        async r => {
          const p = (r as { proposal?: Proposal }).proposal;
          if (!p) { showError('alert plan failed'); return; }
          proposal = p;
          if (paperMode) {
            await executeProposal(); // one-tap fills stay paper-only
          } else {
            orderStatus = 'REVIEW'; // LIVE money always passes REVIEW
            go('REVIEW');
          }
        },
        e => showError(`alert ${e instanceof Error ? e.message : String(e)}`),
      );
    }
    else if (screen === 'TELEGRAM') {
      if (!lastFill) { go('WATCHLIST'); return; }
      postJSON('/api/tg', { text: `GlanceTrade fill: ${lastFill.summary}` }).then(
        () => { tgState = 'sent'; render(false); },
        () => { tgState = 'failed'; render(false); },
      );
    }
    return;
  }

  if (sys === OsEventTypeList.FOREGROUND_ENTER_EVENT) {
    render(false);
    return;
  }
  if (sys === OsEventTypeList.FOREGROUND_EXIT_EVENT || sys === OsEventTypeList.SYSTEM_EXIT_EVENT || sys === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
    flushState();
    if (sys !== OsEventTypeList.FOREGROUND_EXIT_EVENT) unsubscribe();
    return;
  }
});

if (result !== 0) {
  console.log('STARTUP_FAILED no timers started');
} else {
  // Live BTC ref for the ticket screen (quotes for trading come from backend).
  setInterval(() => {
    const drift = (Math.random() - 0.48) * 140;
    btc = Math.max(90000, btc + drift);
    if (btc > sesHi) sesHi = btc;
    if (btc < sesLo) sesLo = btc;
    btcChg = Math.max(-3, Math.min(3, btcChg + drift / 9000));
    eth = Math.max(1000, eth + (Math.random() - 0.5) * 8);
    ethChg = Math.max(-3, Math.min(3, ethChg + drift / 20000));
    hype = Math.max(5, hype + (Math.random() - 0.5) * 0.2);
    hypeChg = Math.max(-3, Math.min(3, hypeChg - drift / 25000));
    port += drift * 0.4;
    portChg = (port / 12190 - 1) * 100;
    spark.push(Math.max(1, Math.min(8, spark[spark.length - 1] + (drift > 0 ? 1 : -1))));
    if (spark.length > 16) spark.shift();
    render(false);
  }, 4000);
}
