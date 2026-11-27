# GlanceTrade backend — security & architecture notes

## Architecture (speed)
```
G2 glasses --BLE--> Even App WebView --fetch--> backend:3001 --https--> Deepgram / NVIDIA / Bankr / Binance / Stooq / Telegram
```
- **One round trip for voice**: `POST /api/voice` (PCM in → transcript+intent+proposal/quote out).
  Fewer BLE hops = faster glance. Quotes/movers cached server-side (20-60s TTL).
- **Zero dependencies**: `node:http` only. No supply chain, instant `npm install`.
- **Serialized bridge queue** on glasses: ticks and taps share one promise chain.

## Trust boundaries
| Layer | Holds | Never holds |
|---|---|---|
| Glasses / `.ehpk` | pairing code (obscurity only — a packaged app is a zip) | API keys, Bankr keys |
| Backend `backend/.env` (gitignored) | NVIDIA, Deepgram, Bankr, Telegram, pairing code | — |
| Upstream | real execution | anything else |

## What's enforced (and where)
- **Double-order impossible**: proposals single-use + 120s expiry; consumed *before* Bankr call.
- **Backend margin cap** `MAX_MARGIN_USD=500` + leverage cap 10 mirror Bankr wallet limits.
  Defense in depth: wallet limits still apply server-side at Bankr.
- **LLM output never trusted**: NVIDIA reply is JSON-extracted, then asset/side/margin/leverage
  re-validated against the allowlist. Bankr prompt is built from validated fields only.
- **Rate limits**: global 120/min/IP, voice 12/min, execute 6/min. Body caps: 2MB audio, 100KB JSON.
- **Upstream timeouts** on everything (15-25s; Bankr poll ≤90s, job continues server-side).
- **Privacy**: audio buffered in RAM only, freed after STT. No audio/transcripts in logs (lengths only).
- **CORS**: `Access-Control-Allow-Origin: *` with NO cookies/credentials; auth is the `x-g2-key`
  header. Safe because the backend holds no browser session to steal.
- **Paper default**: `PAPER_MODE=true` simulates fills until a real `BANKR_API_KEY` lands AND an
  operator flips it. Demo-safe even if someone drives the UI hard.

## Demo-grade auth (know the limits)
- `x-g2-key` pairing code stops casual cross-talk on a LAN, nothing more. It ships inside the
  `.ehpk`, so treat it as public. Production needs: per-user login, TLS (https + cert),
  per-user Bankr keys, IP allowlist on the Bankr key (set at bankr.bot/api-keys).
- Bankr key hygiene (from skill `safety.md`): separate agent account, **NO recipient allowlist**
  on trading keys (it refuses Hyperliquid/Polymarket), spend limits sized to the job, rotate on leak,
  pause wallet first on suspected compromise.
- Secrets were once pasted in chat: keep them out of the repo (`.gitignore` covers `backend/.env`),
  rotate if the log is shared.

## Sandbox limits of this build
- Quotes: Binance (crypto) + Stooq (stocks, ~15min delayed, day move ≈ (close-open)/open).
  Fine for a glance demo; not a brokerage feed.
- Bankr Agent API is async: fills return in seconds-minutes. Glasses show SENDING → FILLED.
  On poll timeout the job keeps running; backend returns `{pending, jobId}` honestly.
- Region: Hyperliquid opens blocked from US/UK/sanctioned. Dubai demo is clear.
