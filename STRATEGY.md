# Strategy

Paper-only launch sniper with a rug filter for the pump.fun bonding-curve replay
(`pumpfun-replay/v2`, 10 SOL paper capital, no real funds, no network, no wallet).

## Why a sniper, not momentum

The first design was a momentum bot (buy accelerating buy pressure, hold up to
1500 slots). On the dev window it scored about **-9.7 SOL**: most curves dump
within minutes of launch, and holding momentum positions rides them to zero —
the kit's own pilot momentum baseline scores about the same (-9.6 SOL). The
reversion pilot scores -3.9 SOL. The only family near breakeven on this window
is the launch sniper (pilot: -0.49 SOL), so the bot is a sniper: be early,
small, and out quickly.

## Entry

Every coin is watched from its CreateEvent. A first buy is decided when the
coin is 2–10 slots old and passes the rug filter:

- real SOL reserve between 0.3 and 30 SOL;
- the creator's own buys in the create slot total at most 0.4 SOL;
- 1–2 distinct non-creator buyers seen before entry (a launch bundled by many
  wallets is a dump in waiting; zero buyers means nobody cares);
- the creator has not sold before entry;
- price at most 7.5% above the create price (skip launches that already ran).

One shot per launch; at most 5 open positions. Buys are capped at 1% of the
coin's real SOL reserve by the harness, so a first buy lands at 0.005–0.008 SOL.

## Sizing: topping up to the guardrail floor

The run needs at least 20 coins with round trips of at least 0.01 SOL, but the
1% reserve cap holds first buys below that. So a position is topped up with up
to 2 adds, each exactly the shortfall to 0.0105 SOL (the 0.0005 margin covers a
buy's paid amount landing a hair under its requested size — the floor is
exact). An add fires only when the position is worth at least 90% of its cost
and a single add lands within 0.001 SOL of the floor; adds far from the floor
are not worth the tx fee.

A subtlety the dev window forced: a coin that gaps up exits on the very batch
its first buy lands, before any add can fire, and the trip never qualifies. So
when an exit fires on a position below the floor and an add could reach it, the
exit is delayed by exactly one batch so the add lands first. A stub position
left behind by an earlier exit is never fed again.

## Exits (whole position, first trigger wins)

- Take profit: close value 10% above cost.
- Stop loss: close value 4% below cost.
- Creator sells while held: exit at once.
- Time limit: 30 slots held (in practice longer, because batches only arrive
  on slots carrying universe events — quiet coins are checked rarely).
- A curve that completes is closed by the replay itself.

## Guardrails

Dev grade (grade-local, process driver): net PnL **+0.0019 SOL**, 67 fills over
22 coins, 22 round trips, max drawdown 0.001 — all 22 coins hold a round trip
of at least 0.01 SOL, so the 20-coin bar is met with 2 coins of slack. The
margin is thin and rests on 4 winning coins; the dev window is one small
sample and the final window is different data, so this is a breakeven-plus
entry, not a forecast.

## Determinism

No clock, no environment, no `Math.random`; iteration only over insertion-ordered
maps fed by the batch stream. The bot does not use the hello seed at all, so the
two grading executions produce byte-identical action logs.
