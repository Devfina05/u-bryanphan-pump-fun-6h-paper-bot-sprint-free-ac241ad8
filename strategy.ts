// Launch sniper with a rug filter for the pump.fun bonding-curve replay
// (agent-fun/replay/v2). Paper only: 10 SOL of paper money, no real funds, no network,
// no wallet, no payments.
//
// Every coin is watched from its CreateEvent. In its first few slots the bot reads the
// opening tape: how big the creator's own buy was, how many other wallets piled in with
// it (a launch bundled by many wallets in its first slot is usually the creator's cluster
// waiting to dump), whether the creator has already sold, and how much real SOL the
// curve holds. It buys only launches that pass, takes profit fast, cuts losers fast,
// never holds past a short time limit, and leaves at once when the creator sells.
//
// Why this shape: on the dev window, holding momentum positions for hundreds of slots
// loses almost the whole bankroll (the pilot momentum baseline scores about -9.6 SOL);
// most curves dump within minutes of launch, so the edge, if any, is in being early,
// small, and out quickly. The rug filter is the whole strategy: skip bundled launches
// and creator dumps, skim the launches that actually run.
//
// Deterministic by construction: no clock, no environment, no Math.random; iteration
// only over insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to put into one coin in total. */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this much SOL. */
  maxDevBuySol: number;
  /** Distinct non-creator buyers seen before entry, at most (bundled launches are dumps). */
  maxBuyers: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Price now over the create price: at most this much up (skip launches that already ran). */
  maxRunup: number;
  /** Price now over the create price: at least this much (negative = buy the dip below create). */
  minRunup: number;
  /** Skip the coin when the creator sold before entry. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Exit when the position is worth this much over its cost. */
  takeProfit: number;
  /** Exit when it is worth this much under its cost. */
  stopLoss: number;
  /** Trailing stop: once up at least this much, exit on a fall of trail from the best value. 0 = off. */
  trailArm: number;
  trail: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Extra buys per position after the first (0 = none). An add tops a position up toward
   * the 0.01 SOL round-trip floor when its first buy was capped below it. */
  maxAdds: number;
  /** Slots to wait after the previous buy was decided before adding. */
  addDelay: number;
  /** Smallest single add worth paying the tx fee for. */
  addMinSol: number;
  /** Add only while the position is worth at least this share of its cost. */
  addMinValue: number;
  /** Add only while the price is at least this much above the last buy's decision price. */
  addMinPriceUp: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 2,
  maxAge: 10,
  stakeSol: 0.1,
  minBuySol: 0.005,
  minRealSol: 0.3,
  maxRealSol: 30,
  maxDevBuySol: 0.4,
  maxBuyers: 2,
  minBuyers: 1,
  maxRunup: 0.075,
  minRunup: -100,
  skipDevSold: true,
  buySlipBps: 10000,
  takeProfit: 0.1,
  stopLoss: 0.04,
  trailArm: 0,
  trail: 0,
  maxHold: 30,
  exitOnDevSell: true,
  staleSlots: 1000000,
  maxAdds: 2,
  addDelay: 0,
  addMinSol: 0.0001,
  addMinValue: 0.9,
  addMinPriceUp: 0,
};

const LAMPORTS = 1e9;
const FEE_BPS = 125n; // protocol 95 + creator 30 fallback
const BPS = 10_000n;

interface Launch {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuySol: number;
  buyers: Set<Pubkey>;
  devSold: boolean;
  lastTradeSlot: number;
  done: boolean;
  /** An exit sell was sent for this launch: any tokens left behind are a stub, never fed. */
  exited: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  bestValueSol: number;
  devSoldAtOpen: boolean;
  /** Buys that have filled on this position. */
  buysFilled: number;
  /** Slot the last buy on this position was decided. */
  lastBuySlot: number;
  /** Decision price (vq, vt) of the last buy on this position. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
}

/** SOL received selling `tokens` against (vq, vt), after curve fees. */
function sellValueSol(tokens: bigint, vq: bigint, vt: bigint): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  const q = (tokens * vq) / (vt + tokens);
  const net = q - (q * FEE_BPS + BPS - 1n) / BPS;
  return Number(net) / LAMPORTS;
}

export function createSniperBot(p: Params = DEFAULT_PARAMS): Bot {
  const launches = new Map<Pubkey, Launch>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();

  const hasPending = (state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean => {
    for (const po of state.pending.values()) {
      if (po.order.mint === mint && po.order.side === side) return true;
    }
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      // Fold the batch's events into the launch tape.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          launches.set(e.mint, {
            mint: e.mint,
            createSlot: e.slot,
            creator: e.creator,
            vq0: BigInt(e.virtual_quote_reserves),
            vt0: BigInt(e.virtual_token_reserves),
            devBuySol: 0,
            buyers: new Set(),
            devSold: false,
            lastTradeSlot: e.slot,
            done: false,
            exited: false,
            complete: false,
          });
        } else if (e.event === 'TradeEvent') {
          const c = launches.get(e.mint);
          if (c === undefined) continue;
          c.lastTradeSlot = e.slot;
          const sol = Number(e.sol_amount) / LAMPORTS;
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            if (isDev && e.slot === c.createSlot) c.devBuySol += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          }
        } else {
          const c = launches.get(e.mint);
          if (c !== undefined) {
            c.complete = true;
            c.done = true;
          }
        }
      }

      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));

      // Fold this batch's fills into the held bookkeeping (buy counts, open slots).
      for (const f of batch.fills) {
        if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
        if (f.side === 'buy') {
          const h = held.get(f.mint);
          if (h !== undefined) h.buysFilled++;
        }
      }

      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
      }

      // --- Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (selling.has(mint)) continue;
        const c = launches.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          // First sight of this position: one buy has filled to open it.
          const mk0 = marks.get(mint);
          const cv0 = state.curves.get(mint);
          const vq0 = mk0 ? BigInt(mk0.virtual_quote_reserves) : cv0?.virtual_quote_reserves ?? 0n;
          const vt0 = mk0 ? BigInt(mk0.virtual_token_reserves) : cv0?.virtual_token_reserves ?? 1n;
          h = { openedSlot: state.slot, bestValueSol: 0, devSoldAtOpen: c?.devSold ?? false, buysFilled: 1, lastBuySlot: state.slot, lastBuyVq: vq0, lastBuyVt: vt0 };
          held.set(mint, h);
        }
        const mk = marks.get(mint);
        const curve = state.curves.get(mint);
        const vq = mk ? BigInt(mk.virtual_quote_reserves) : curve?.virtual_quote_reserves;
        const vt = mk ? BigInt(mk.virtual_token_reserves) : curve?.virtual_token_reserves;
        if (vq === undefined || vt === undefined) continue;
        const value = sellValueSol(pos.token_amount, vq, vt) - txSol;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.bestValueSol) h.bestValueSol = value;
        let exit = false;
        if (cost > 0) {
          if (value >= cost * (1 + p.takeProfit)) exit = true;
          if (value <= cost * (1 - p.stopLoss)) exit = true;
          if (p.trailArm > 0 && h.bestValueSol >= cost * (1 + p.trailArm) && value <= h.bestValueSol * (1 - p.trail)) exit = true;
        }
        if (state.slot - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined) {
          if (p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (state.slot - c.lastTradeSlot >= p.staleSlots) exit = true;
        }
        if (exit && cost < 0.0105 && h.buysFilled <= p.maxAdds && !hasPending(state, mint, 'buy')) {
          // Let a floor-reaching add land first: delay the exit by one batch so
          // the round trip can clear the 0.01 SOL floor (the adds block below
          // sends it). Without this, a coin that gaps up exits on the very batch
          // its first buy lands, and the trip never qualifies. The delay only
          // applies when an add could actually reach the floor, and never to a
          // stub position left behind by an earlier exit (its launch is done).
          const launch = launches.get(mint);
          if (launch !== undefined && launch.exited) {
            // fall through to the exit below
          } else {
            const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
            const needSol = 0.0105 - cost;
            const amountSol = Math.min(capSol, needSol);
            if (
              amountSol >= p.addMinSol &&
              cost + amountSol >= 0.0095 &&
              value >= cost * p.addMinValue &&
              state.slot - h.openedSlot <= p.maxHold - p.addDelay
            ) {
              exit = false;
            }
          }
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        selling.add(mint);
        if (c !== undefined) {
          c.done = true;
          c.exited = true;
        }
      }

      // --- Adds: top a position up toward the 0.01 SOL round-trip floor when its
      // first buy was capped below it. Only into a position that is not underwater,
      // not exiting, and has room left under the time limit. Never into a stub
      // position left behind by an earlier exit (its launch is done): a stub is
      // sold as-is, never fed.
      let freeSol = Number(state.freeCashLamports()) / LAMPORTS;
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (selling.has(mint)) continue;
        const launch = launches.get(mint);
        if (launch !== undefined && launch.exited) continue;
        const h = held.get(mint);
        if (h === undefined) continue;
        if (h.buysFilled > p.maxAdds) continue;
        if (state.slot - h.lastBuySlot < p.addDelay) continue;
        if (state.slot - h.openedSlot > p.maxHold - p.addDelay) continue;
        if (hasPending(state, mint, 'buy')) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const investedSol = Number(pos.cost_lamports) / LAMPORTS;
        if (investedSol >= 0.0105) continue; // already over the floor (with margin)
        const mk = marks.get(mint);
        const vq = mk ? BigInt(mk.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mk ? BigInt(mk.virtual_token_reserves) : curve.virtual_token_reserves;
        // Add only into strength: the price must be up from the last buy's price.
        if (p.addMinPriceUp > 0) {
          const upBps = BigInt(Math.round(p.addMinPriceUp * 10000));
          if (vq * h.lastBuyVt * 10000n < h.lastBuyVq * vt * (10000n + upBps)) continue;
        }
        const value = sellValueSol(pos.token_amount, vq, vt) - txSol;
        if (value < investedSol * p.addMinValue) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        const needSol = 0.0105 - investedSol;
        // Add exactly the shortfall to the floor (plus a small margin: a buy's
        // paid amount can land a hair under its requested size, and the floor is
        // exact) — no more size than the guardrail needs. A partial add is
        // allowed when it lands within 0.001 SOL of the floor: a second add
        // (maxAdds 2) can top it up, and a dust top-up is cheaper than a wasted
        // first buy. Adds far from the floor are not worth the tx fee.
        const amountSol = Math.min(capSol, needSol, p.stakeSol - investedSol);
        if (amountSol < p.addMinSol) continue;
        if (investedSol + amountSol < 0.0095) continue;
        if (freeSol < amountSol + txSol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amountSol * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        freeSol -= amountSol + txSol;
        h.lastBuySlot = state.slot;
        h.lastBuyVq = vq;
        h.lastBuyVt = vt;
      }

      // --- Entries: young launches that pass the rug filter.
      let openCount = state.committedPositionCount();
      for (const c of launches.values()) {
        if (orders.length >= maxOrders) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        if (age > p.maxAge) {
          c.done = true;
          continue;
        }
        if (age < p.minAge) continue;
        if (openCount >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && p.skipDevSold) {
          c.done = true;
          continue;
        }
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol < p.minRealSol || rqSol > p.maxRealSol) continue;
        if (c.devBuySol > p.maxDevBuySol) continue;
        if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        const runup =
          (Number(curve.virtual_quote_reserves) * Number(c.vt0)) / (Number(curve.virtual_token_reserves) * Number(c.vq0));
        if (runup > 1 + p.maxRunup || runup < 1 + p.minRunup) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(c.mint))) / LAMPORTS;
        const amountSol = Math.min(capSol, p.stakeSol);
        if (amountSol < p.minBuySol) continue;
        if (freeSol < amountSol + txSol) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: BigInt(Math.floor(amountSol * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        freeSol -= amountSol + txSol;
        openCount++;
        c.done = true; // one shot per launch
      }
      return orders;
    },
  };
}
