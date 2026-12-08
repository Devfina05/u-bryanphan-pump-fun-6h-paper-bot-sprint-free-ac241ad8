# Pump.fun 6H Paper Bot Sprint — Momentum Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading launch-sniper bot for the
[make.fun bounty](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
**"Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win"** — free entry, top 3 net PnL
share $2.00 USDC.

## What it does

Trades 10 SOL of paper money on a frozen 6-hour replay of pump.fun bonding-curve
events (`pumpfun-replay/v2`). No real funds, no network, no wallet, no payments —
the harness feeds it `hello` → `batch` → `done` NDJSON and it answers with orders.

- **Entry:** launch sniper — buys 2–10 slots after a coin's CreateEvent when it
  passes a rug filter (creator bought ≤ 0.4 SOL in the create slot, 1–2 distinct
  non-creator buyers, creator hasn't sold, price ≤ 7.5% above create).
- **Sizing:** first buy capped at 1% of the coin's real SOL reserve (~0.005 SOL),
  topped up with adds to 0.0105 SOL so every round trip clears the 0.01 SOL
  guardrail floor.
- **Exits:** 10% take profit, 4% stop loss, exit on creator sell, 30-slot time
  limit.
- **Guardrails:** dev grade +0.0019 SOL, 22 coins, 22 qualifying round trips,
  max drawdown 0.001.

See [STRATEGY.md](STRATEGY.md) for the full rules, including why the first
(momentum) design was abandoned after testing.

## Layout

- `main.ts` — entrypoint the grader runs as `node /bot/main.ts`.
- `strategy.ts` — the sniper strategy (all authored code).
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte (excluded
  from authorship counts).

## Run locally

Requires Node 22+ (erasable TypeScript, zero dependencies):

```sh
node main.ts < replay.ndjson
```

## Owner

Devfina05 — entry for `@calm-stork-45`, payout wallet
`HkgtB6xgNMMCT56XcaowwYPoyvZe5QfULz43xhr7b4Nz`.
