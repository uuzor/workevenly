# GlanceTrade G2 — watchlist-to-fill trading at a glance

**Even Realities × Heads Up hackathon** · Main track: **03 Exchanges & Stocks** · Second track: **02 Crypto & DeFi** · Also entered: **Best Telegram integration**

> A WatchOS-style trading app (inspired by Aura's `watchos-trading-80` 32-screen flow) rebuilt for Even G2's 576×288 monochrome display: one glanceable thing per screen, voice in, **one tap to confirm**. Paper trading only — no real money moves.

## The problem
Checking a position means pulling out your phone, unlocking it, opening an app, and reading a dashboard. For a 5-second question — *"is BTC breaking out, should I buy $100?"* — that's a 30-second interruption.

## What it does
GlanceTrade puts the trading session on your glasses:
1. **Read** — portfolio, quote, movers, alerts, all glance-sized with a two-pane green-line layout.
2. **Write** — hold your temple, say *"long $100 of bitcoin"*, see the parsed order on glass, tap **YES** once. Double-tap cancels. No dictation, no phone.
3. **Confirm** — paper fills land on glass with price + fee, and are pushed to Telegram.

Demo (simulator, 60 seconds): `WATCHLIST →(tap) DETAIL →(tap) TICKET →(tap) REVIEW (proposal) →(tap YES) FILLED ★ PAPER`. Voice path: hold temple → speak → release → REVIEW → YES.

## Screens (9 + MAP + ERROR)
| Screen | Shows | Tap does |
|---|---|---|
| WATCHLIST | Portfolio + BTC/ETH/HYPE + session sparkline, PAPER labeled | → BTC detail (swipe up: MAP) |
| DETAIL | Demo BTC + session Hi/Lo (tracked live on-device) | → buy ticket |
| ALERT | Breakout alert, one-tap paper trade | YES fills / NO dismisses |
| TICKET | 5 margin presets ($25–$500), cursor + live summary box | plans via backend → REVIEW |
| REVIEW | Transcript + parsed order + PAPER tag + 1-use proposal | YES executes / dbl backs out (cancels draft) |
| QUOTE / MOVERS | Voice answers: single quote or top crypto + stocks | quote → buy draft |
| MAP | Jump list (swipe-up from home), empties hidden | tap jumps anywhere |
| TELEGRAM | Fill pushes (appears once a bot token is set) | tap pushes last fill |
| FILLED / ERROR | Receipt with price + fee / plain-word errors, never stack traces | — |

Marker language: `●` live · `○` pending/demo · `★` done · `■` section/armed · `>` action row.

## Quickstart (simulator, ~5 min)
Prereqs: Node.js 18+, the Even Hub simulator (`npm i -g @evenrealities/evenhub-simulator`).

```bash
cd glancetrade-g2
npm install

# backend: copy env template, fill your own keys (never commit .env)
Copy-Item backend/.env.example backend/.env   # then edit with the table below
node backend/server.js                 # :3001 — quotes, STT, parse, paper fills

# glasses app (second terminal)
npm run dev                            # :5173
evenhub-simulator -g http://127.0.0.1:5173 --automation-port 9898
```
Drive it: simulator `Up/Down` = swipe, `Click` = tap, `Double Click` = back, hold-click = voice (needs a mic: `--aid`). Or drive it headless via `:9898/api/input`.

### backend/.env
| Var | Used for | Required for |
|---|---|---|
| `PAIRING_CODE` | `x-g2-key` header (LAN-demo grade) | always (any value, must match app) |
| `DEEPGRAM_API_KEY` | voice → text | voice screens |
| `NVIDIA_API_KEY` / `AI_MODEL` | intent parse (strict-JSON, validated) | voice + plan |
| `BANKR_API_KEY` | live execution (agent prompt) | LIVE mode only |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | fill pushes | Telegram screen |
| `PAPER_MODE=true` | simulated fills, Bankr untouched | default; set `false` only to go live |

Quotes need no keys (Binance public + Yahoo). Without Deepgram/NVIDIA keys, taps that need parsing show an honest error — ticks, nav, stepper and paper flow still demo cleanly.

### On real glasses
```bash
npx evenhub qr --url http://<your-LAN-ip>:5173
```
Then add `http://<your-LAN-ip>:3001` to the `network` whitelist in `app.json`, rebuild, re-scan. (Simulator build already whitelists `127.0.0.1:3001`.)

### Pack for submission
```bash
npm run build && npx evenhub pack app.json dist -o glancetrade-g2.ehpk
```

## How it works (60 seconds)
- **Glasses** (`src/main.ts`, Vite+TS+SDK): 2-container green-line layout (left flow + right context box), one event-capture container. Ticks via `textContainerUpgrade` (no flicker), layout changes via `rebuildPageContainer`. Swipe walks screens (empties skipped), double-tap is a true back-stack, long-press streams 16kHz PCM.
- **Backend** (`backend/server.js`, zero dependencies): `/api/voice` (WAV-wrap → Deepgram → NVIDIA parse → proposal/quote/movers in one round trip), `/api/plan`, `/api/execute` (single-use expiring proposals — double-tap can't double-order), `/api/quote` + `/api/movers` (cached), `/api/tg`. Backend margin cap $500 mirrors Bankr wallet limits; NVIDIA output is re-validated against an allowlist (never trusted raw).
- **Orders are isolated-margin market orders** (Hyperliquid docs: cross is the venue default, the Bankr agent path opens isolated; market fills immediately or cancels). Displayed fee = venue taker 0.045% + Bankr builder 0.1% of notional.
- **Execution**: paper fill by default. LIVE = `PAPER_MODE=false` + `BANKR_API_KEY` + Bankr Club (or Max Mode credits) — then tap-YES sends a validated natural-language prompt to the Bankr agent (Hyperliquid perps), polls the job, and reports the fill.

## Money safety (submission rules)
- Paper mode default; simulated fills are labeled `PAPER` on every screen.
- No keys in the app or repo (`backend/.env` is gitignored; pairing code is obscurity-only, documented as such).
- Backend enforces margin ≤ $500 and leverage ≤ 10; proposals expire in 120s and are consumed on first use.
- No custody, no advice (`ref only — not advice` on quotes). Hyperliquid blocks perps opens from the US/UK (venue rule, enforced venue-side); read-only data where possible.

## Built with (Even Hub skills)
`quickstart` + `template:minimal` scaffold · `glasses-ui` (containers/lifecycle) · `handle-input` (routing, back-stack, long-press) · `device-features` (mic/localStorage; `background-state` API isn't in published SDK 0.0.16 — localStorage used instead, documented in code) · `design-guidelines` + `font-measurement` (green-line, LVGL-safe glyphs) · `test-with-simulator` + `simulator-automation` (every flow driven and screenshotted via `:9898`) · `build-and-deploy`/`cli-reference` (`.ehpk` packs clean).

## Feature requests for the underlying APIs (up to 5)
1. **Even Hub SDK**: atomic multi-container text update (one call for N containers — halves tick traffic).
2. **Even Hub SDK**: in-place list-item update (today lists require a full page rebuild).
3. **Even Hub simulator**: mic injection over the automation API (can't e2e-test voice headlessly today).
4. **Bankr Agent API**: a `dryRun` flag returning the exact order preview without creating a job (for confirm screens).
5. **Hyperliquid**: testnet faucet without a mainnet-deposit prerequisite (blocks hackathon paper-trading setups).

## Project layout
```
glancetrade-g2/
  src/main.ts            # glasses app (screens, input, voice capture)
  app.json               # manifest (network whitelist for backend)
  backend/server.js      # zero-dep proxy: STT/parse/quotes/execute/Telegram
  backend/.env           # YOUR keys (gitignored — never commit)
  backend/SECURITY.md    # threat model + safety notes
  backend/.env.example     # template (copy to .env, never commit .env)
  backend/*check*.mjs + probe-*.mjs
                         # read-only service probes + flow tests
  docs/bankr/BANKR.md    # Bankr skill notes used in this build
  glancetrade-g2.ehpk    # packed build (after `npm run build` + pack)
```

Built Nov 26–29, 2026 for the hackathon. Paper only. No user funds touched.

## Demo video
_record ≤3 min on simulator (and G2 hardware if available), following the 60-second script in "What it does" above; link the DoraHacks submission video here after upload._
