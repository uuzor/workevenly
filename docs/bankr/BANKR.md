# Bankr skill — local copy for GlanceTrade G2 backend work
Source: https://github.com/BankrBot/skills/tree/main/bankr
Saved files: SKILL.md (this file abridged — full text in conversation), references/hyperliquid.md,
references/leverage-trading.md, references/safety.md, references/agent-api.md.

## What Bankr gives us (REST at https://api.bankr.bot, header X-API-Key: bk_...)
Agent API (async jobs): POST /agent/prompt -> {jobId, threadId} -> poll GET /agent/job/{jobId}
  every ~2s (pending/processing/completed/failed/cancelled) -> read .response / .richData.
  POST /agent/job/{jobId}/cancel. Needs agentApiEnabled + Club (1000/day) or Max Mode (100/day).
Wallet API (sync): GET /wallet/me (key check), GET /wallet/portfolio (?include=pnl),
  POST /wallet/swap-quote, POST /wallet/swap (needs idempotencyKey, output returns to own wallet),
  POST /wallet/transfer, /wallet/sign, /wallet/submit, bridge endpoints for HYPE HyperEVM<->Elysium.

## Hyperliquid perps via natural-language agent prompts (references/hyperliquid.md)
- "Long $100 of BTC on hyperliquid with 10x" — dollar amount is MARGIN, not notional.
- Limit: "Long $100 of BTC at $60000 on hyperliquid". Spot: "Buy $50 of HYPE on hyperliquid".
- TP/SL absolute / ROE% / price-move. Manage: positions, close %, leverage, margin, cancel.
- Unified account auto-enabled; trade funds itself (auto-deposits shortfall from EVM USDC).
- Region-gated OPENS (US/UK/sanctioned refused incl. raw signing; closes always work). Dubai demo = fine.
- Requires Bankr-managed (embedded) wallet. Fees: Hyperliquid fees + 0.1% Bankr builder fee on perps.
- Avantis (Base) alternative: "Long TSLA with 5x leverage on avantis". 24/7 crypto; equities only market-hours.
- Polymarket: separate reference (polymarket.md) — Track 02 second leg if needed.

## Safety rails (references/safety.md) — these ARE the confirmation story
- Wallet limits $500/day + $500/tx default, enforced on EVERY path incl. Hyperliquid + Polymarket.
  Only the user can raise at bankr.bot -> Security. No-MFA accounts capped at $1000 + no raw contract calls.
- NEVER put a recipient allowlist on the trading key: it REFUSES Hyperliquid perp/spot trades,
  closes, deposits, Avantis opens, Polymarket. Bound the key with spend limits + IP allowlist instead.
- One Bankr account per user (separate email = separate wallet). Backend holds bk_ keys server-side,
  mapped to user id. Glasses never see keys (also an Even Hub submission rule).
- Incident: pause wallet at bankr.bot Security first, then rotate key.

## Agent wallet for this project
- Mint via headless email login (bankr login email <email> --code <otp> --accept-terms --key-name <name>)
  or bankr login --api-key bk_... Store as BANKR_API_KEY in backend/.env (gitignored, never committed).
- Check: bankr whoami / GET /wallet/me. Fund with only demo money (gas + margin).
