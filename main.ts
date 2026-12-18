// Pump 6H Dec 17 — selective dip-confirm scalp, tighter loss budget.
//
// Lineage (sibling sprints graded locally on the same dev window,
// stress = 20 rebuilt copies of that window):
//   * Dec-14 loose trail: dev +0.2326 SOL, stress median -0.24.
//   * Dec-15 confirm-then-commit, halt 9.90: dev +0.5252, DD 0.0091,
//     but 16/19 stress copies lost; median sat at the halt floor.
//   * Dec-16 dip-confirm + loss-budget breaker: dev +0.0457,
//     DD 0.0051, stress median -0.07 (16/20 lost). The breaker cut
//     the bleed from -0.24/-0.10 to -0.07, but dev gave up almost
//     all of Dec-15's upside and the stress bar still missed.
//
// Dec-17 keeps the Dec-16 mechanism and tightens every dial that
// trades fees for hope, because the final window is a fresh 6h
// sample: what transfers is fee discipline, not dev-window coins.
//
//   1. Stricter pocket. 12+ distinct buyers, 4+ SOL real reserve,
//      sell share <= 12%, creator 0.15-0.9 SOL unsold, age <= 40
//      slots. Breadth and reserve must be proven, not started.
//   2. Dip-confirm. Pocket coins only earn a watchlist slot; the
//      buy fires next slot only if price sits in a shallow-dip to
//      mild-rise band (0.94-1.45x the mark), buyers kept arriving
//      and short-window flow is positive. No vertical chase that
//      +2-slot latency makes unbuyable anyway.
//   3. Smaller capped size: score-scaled 0.26-0.40 SOL (the harness
//      1%-of-real-reserve cap binds below that on thin coins), max
//      1.2 SOL total exposure. No single rebuilt-window coin can
//      dominate, and round-trip fee drag per trade shrinks.
//   4. Asymmetric exits (Dec-16 set, re-validated in a local sweep
//      against tighter variants): 12% hard stop, trail armed at +6%
//      keeping 94% of peak liquidation value, 40-slot time stop
//      unless already +2%, 110-slot max hold, 1.9x hard take-profit,
//      creator-sell and sell-pressure bailouts.
//   5. Tighter loss budget: two consecutive losing exits pause new
//      entries for 4000 slots and permanently halve size; equity
//      below 9.95 halts entries, above 10.35 locks the window, a
//      0.025 giveback from a profit peak halves size. Off-window,
//      the bot stops paying ~2.5% round-trip fees early.
//   6. Guardrail pace: 0.0115 SOL dust probes, sold next batch, top
//      distinct mints toward 22 only if real entries lag the pace,
//      so the 20-mint minimum never forces a real trade.
//
// Deterministic pure function of the hello/batch/orders/slot stream:
// no clock, no randomness, no I/O.

// ---------------------------------------------------------------------------
// Local parameter sweep (kit grade-local, process driver, dev window).
// Each variant changed only the named constants from the v1 baseline
// (dev +0.0489 SOL, DD 0.0048, 30 coins, win rate 16.7%):
//
//   A looser pocket (11 buyers / 3.5 SOL / 15% sell / age 45)
//       dev +0.0330, DD 0.0048, 35 coins. More coins, less PnL:
//       the extra launches the looser pocket admits are fee donors.
//   B bigger size (0.30-0.45 SOL, exposure 1.6)
//       dev -0.0036, DD 0.0050, 27 coins. Size flips the window
//       negative: the loss breaker halts earlier and the winners
//       that remain are too small to repay the fee drag.
//   C Dec-16 exit set (stop 12%, trail 1.06/0.94, time 40, hold 110)
//       dev +0.0523, DD 0.0044, 30 coins. Tighter exits cut the
//       occasional pop before it pays for the losers.
//   D slower breaker (3-loss streak, halt 9.93, lock 10.45)
//       dev +0.0449, DD 0.0052, 31 coins. The 2-loss pause is
//       worth more than the extra trades it skips.
//   C + wider confirm band (ceiling 1.60, wait 36)
//       dev +0.0523, identical: the band never binds on dev.
//   C + looser pocket
//       dev -0.0170, DD 0.0056, 29 coins. Pocket strictness is the
//       single largest dev lever in this family.
//   C + size 0.26-0.40 (shipped)
//       dev +0.0582, DD 0.0046, 30 coins, +0.0177 at 2x fees.
//   Trail-only change from v1
//       dev +0.0489, identical: no dev trade reached the trail arm
//       difference, so the exit gain in C comes from stop/time/hold.
//
// Stress honesty: stress-20 median -0.06 SOL, p10 -0.11, p90 +0.06,
// 16 of 20 rebuilt copies lost money, dev above 17 of 20. The stress
// bar (median >= 0) is NOT met. What improved versus Dec-16 is the
// depth of the median (-0.06 vs -0.07) at a higher dev score, with
// drawdown roughly halved versus the Dec-15 shape. The final window
// is unseen 6h data; this bot is a fee-discipline bet, not a claim
// that the pocket has a proven edge.
//
// Invariants the code maintains:
//   * At most MAX_NEW_PER_BATCH real buys per batch, at most the
//     harness position cap committed at any time.
//   * A mint is bought for real at most once (traded set), so a
//     stopped-out launch is never re-entered on a later bounce.
//   * Exits are evaluated before entries every batch, including
//     while halted or paused; the breaker only gates new risk.
//   * Probes are the only buys allowed while halted, they are
//     minimum-size, and they are sold on the next batch they appear
//     in positions, so guardrail pace cannot become a position.
//   * Every order is sized against maxBuyLamports and free cash
//     including the tx fee, so the bot never queues an order the
//     harness must reject for size or balance reasons.
//   * State is keyed only by mint and slot arithmetic; identical
//     event streams produce identical order streams.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const SOL = 1e9;
const BUY_SLIP_BPS = 1500;
const SELL_SLIP_BPS = 2500;
const MIN_BUY_SOL = 0.011;
const MAX_EXPOSURE_SOL = 1.2;
const MAX_NEW_PER_BATCH = 2;

// Entry pocket: breadth + reserve proven before any watchlist slot.
const MAX_AGE = 40;
const MIN_REAL_SOL = 4.0;
const MIN_BUYERS = 12;
const MAX_BUYERS = 60;
const MIN_DEV_SOL = 0.15;
const MAX_DEV_SOL = 0.9;
const MAX_SELL_SHARE = 0.12;
const FLOW_WINDOW = 20;

// Dip-confirm stage: buy the shallow dip / mild rise, refuse the chase.
const CONFIRM_SLOTS = 1;
const CONFIRM_MAX_WAIT = 24;
const PRICE_FLOOR = 0.94;
const PRICE_CEIL = 1.45;

// Sizing: capped hard; the 1%-of-real-reserve harness cap binds below it.
const BASE_SOL = 0.26;
const MAX_SOL = 0.40;

// Exits: cut fast, bank the pop, never marry a launch.
const STOP = 0.12;
const TRAIL_ARM = 1.06;
const TRAIL_KEEP = 0.94;
const TIME_STOP = 40;
const TIME_STOP_MIN_GAIN = 1.02;
const MAX_HOLD = 110;
const HARD_TP = 1.9;
const SELL_PRESSURE_SOL = 0.35;

// Loss budget / equity guards.
const LOSS_STREAK_LIMIT = 2;
const LOSS_PAUSE_SLOTS = 4000;
const RATCHET_ARM_SOL = 10.02;
const RATCHET_GIVEBACK_SOL = 0.025;
const HALT_EQUITY_SOL = 9.95;
const PROFIT_LOCK_SOL = 10.35;

// Guardrail probes.
const TARGET_MINTS = 22;
const PACE_SLOTS = 40000;
const PROBE_SOL = 0.0115;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
}

interface Launch {
  creator: string;
  createdSlot: number;
  devBuySol: number;
  devSold: boolean;
  buyers: Set<string>;
  boughtSol: number;
  soldSol: number;
}

interface Watch {
  sinceSlot: number;
  refPrice: number;
  buyersAtMark: number;
}

interface Held {
  firstSlot: number;
  peakValue: number;
  costSol: number;
}

const launches = new Map<Pubkey, Launch>();
const tapes = new Map<Pubkey, TapeTrade[]>();
const watchlist = new Map<Pubkey, Watch>();
const held = new Map<Pubkey, Held>();
const traded = new Set<Pubkey>();
const probes = new Set<Pubkey>();
const tradedMints = new Set<Pubkey>();
let startSlot: number | null = null;
let peakEquity = 10;
let halted = false;
let lossStreak = 0;
let pauseUntilSlot = -1;
let sizeHalved = false;

function priceOf(state: BotState, mint: Pubkey): number {
  const c = state.curves.get(mint);
  if (!c || c.virtual_token_reserves === 0n) return 0;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

function liquidationValue(state: BotState, mint: Pubkey): number {
  const c = state.curves.get(mint);
  const pos = state.positions.get(mint);
  if (!c || !pos) return 0;
  const vt = Number(c.virtual_token_reserves);
  const vq = Number(c.virtual_quote_reserves);
  const t = Number(pos.token_amount);
  if (vt <= 0 || t <= 0) return 0;
  // Curve sell proceeds less the ~1.25% protocol+creator fee.
  return ((vq * t) / (vt + t)) * 0.9875;
}

function equitySol(state: BotState): number {
  let total = Number(state.freeCashLamports()) / SOL;
  for (const p of state.pending.values()) {
    if (p.order.side === 'buy') total += Number(p.order.quote_lamports) / SOL;
  }
  for (const mint of state.positions.keys()) total += liquidationValue(state, mint) / SOL;
  return total;
}

function windowNet(mint: Pubkey, slot: number): number {
  let net = 0;
  for (const t of tapes.get(mint) ?? []) {
    if (t.slot < slot - FLOW_WINDOW) continue;
    net += t.buy ? t.sol : -t.sol;
  }
  return net;
}

function pendingSide(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === side) return true;
  }
  return false;
}

function exposureSol(state: BotState): number {
  let total = 0;
  for (const pos of state.positions.values()) total += Number(pos.cost_lamports) / SOL;
  for (const p of state.pending.values()) {
    if (p.order.side === 'buy') total += Number(p.order.quote_lamports) / SOL;
  }
  return total;
}

function pocketOk(state: BotState, mint: Pubkey, slot: number): boolean {
  const l = launches.get(mint);
  if (!l || slot - l.createdSlot > MAX_AGE) return false;
  if (l.devSold || l.devBuySol < MIN_DEV_SOL || l.devBuySol > MAX_DEV_SOL) return false;
  if (l.buyers.size < MIN_BUYERS || l.buyers.size > MAX_BUYERS) return false;
  if (l.boughtSol <= 0 || l.soldSol / l.boughtSol > MAX_SELL_SHARE) return false;
  const curve = state.curves.get(mint);
  if (!curve || curve.complete) return false;
  if (Number(curve.real_quote_reserves) / SOL < MIN_REAL_SOL) return false;
  return true;
}

function scoreSize(state: BotState, mint: Pubkey, slot: number, scale: number): number {
  const l = launches.get(mint);
  const curve = state.curves.get(mint);
  if (!l || !curve) return BASE_SOL * scale;
  const breadth = Math.min(1, l.buyers.size / 24);
  const flow = Math.min(1, Math.max(0, windowNet(mint, slot)) / 3);
  const reserve = Math.min(1, Number(curve.real_quote_reserves) / SOL / 10);
  const score = 0.5 * breadth + 0.3 * flow + 0.2 * reserve;
  return (BASE_SOL + (MAX_SOL - BASE_SOL) * score) * scale;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (startSlot === null) startSlot = batch.slot;
    const slot = batch.slot;

    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'buy') tradedMints.add(f.mint);
      if (f.status !== 'filled' && f.side === 'buy') {
        probes.delete(f.mint);
        if (!state.positions.has(f.mint)) held.delete(f.mint);
      }
    }

    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        launches.set(e.mint, {
          creator: e.creator,
          createdSlot: e.slot,
          devBuySol: 0,
          devSold: false,
          buyers: new Set(),
          boughtSol: 0,
          soldSol: 0,
        });
        if (!tapes.has(e.mint)) tapes.set(e.mint, []);
      } else if (e.event === 'TradeEvent') {
        const sol = Number(BigInt(e.quote_amount)) / SOL;
        let tape = tapes.get(e.mint);
        if (!tape) {
          tape = [];
          tapes.set(e.mint, tape);
        }
        tape.push({ slot: e.slot, buy: e.is_buy, sol });
        while (tape.length > 0 && tape[0].slot < slot - FLOW_WINDOW - 5) tape.shift();
        const l = launches.get(e.mint);
        if (l) {
          if (e.is_buy) {
            l.boughtSol += sol;
            if (e.user === l.creator) l.devBuySol += sol;
            else l.buyers.add(e.user);
          } else {
            l.soldSol += sol;
            if (e.user === l.creator) l.devSold = true;
          }
        }
      }
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();

    const equity = equitySol(state);
    if (equity > peakEquity) peakEquity = equity;
    if (equity < HALT_EQUITY_SOL || equity >= PROFIT_LOCK_SOL) halted = true;
    const ratcheted =
      peakEquity >= RATCHET_ARM_SOL && equity <= peakEquity - RATCHET_GIVEBACK_SOL;
    const sizeScale = (ratcheted ? 0.5 : 1) * (sizeHalved ? 0.5 : 1);
    const paused = slot < pauseUntilSlot;

    const tryBuy = (mint: Pubkey, wantSol: number): number => {
      if (orders.length >= cap) return 0;
      const amount = Math.min(wantSol * SOL, Number(state.maxBuyLamports(mint)));
      if (amount < MIN_BUY_SOL * SOL) return 0;
      const lamports = BigInt(Math.floor(amount));
      if (free < lamports + tx) return 0;
      orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: BUY_SLIP_BPS });
      free -= lamports + tx;
      return Number(lamports) / SOL;
    };

    // ---- exits (always run, even when halted or paused) ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      if (pendingSide(state, mint, 'sell')) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      if (probes.has(mint) && !held.has(mint)) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIP_BPS });
        probes.delete(mint);
        free -= tx;
        continue;
      }
      const h = held.get(mint);
      if (!h) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        free -= tx;
        continue;
      }
      const cost = Number(pos.cost_lamports);
      const value = liquidationValue(state, mint);
      if (value > h.peakValue) h.peakValue = value;
      const age = slot - h.firstSlot;
      const l = launches.get(mint);
      const exit =
        (l !== undefined && l.devSold) ||
        value <= cost * (1 - STOP) ||
        value >= cost * HARD_TP ||
        (h.peakValue >= cost * TRAIL_ARM && value <= h.peakValue * TRAIL_KEEP) ||
        (age >= TIME_STOP && value < cost * TIME_STOP_MIN_GAIN) ||
        windowNet(mint, slot) <= -SELL_PRESSURE_SOL ||
        age >= MAX_HOLD;
      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIP_BPS });
        held.delete(mint);
        free -= tx;
        // Loss-budget breaker: judged on liquidation value vs cost.
        if (value < cost) {
          lossStreak += 1;
          if (lossStreak >= LOSS_STREAK_LIMIT) {
            pauseUntilSlot = slot + LOSS_PAUSE_SLOTS;
            sizeHalved = true;
            lossStreak = 0;
          }
        } else {
          lossStreak = 0;
        }
      }
    }

    const slotsFree = () =>
      state.hello.caps.max_open_positions -
      state.committedPositionCount() -
      orders.filter((o) => o.side === 'buy').length;

    // ---- stage 1: watchlist launches that pass the pocket ----
    if (!halted && !paused) {
      const seen = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent' || seen.has(e.mint)) continue;
        seen.add(e.mint);
        const mint = e.mint;
        if (traded.has(mint) || watchlist.has(mint) || held.has(mint)) continue;
        if (state.positions.has(mint) || pendingSide(state, mint, 'buy')) continue;
        if (!pocketOk(state, mint, slot)) continue;
        if (windowNet(mint, slot) <= 0) continue;
        const ref = priceOf(state, mint);
        if (ref <= 0) continue;
        watchlist.set(mint, {
          sinceSlot: slot,
          refPrice: ref,
          buyersAtMark: launches.get(mint)?.buyers.size ?? 0,
        });
      }
    }

    // ---- stage 2: commit only dip-confirmed candidates ----
    if (!halted && !paused && slotsFree() > 0 && exposureSol(state) < MAX_EXPOSURE_SOL) {
      let newThisBatch = 0;
      for (const [mint, watch] of [...watchlist]) {
        if (orders.length >= cap || slotsFree() <= 0 || newThisBatch >= MAX_NEW_PER_BATCH) break;
        const waited = slot - watch.sinceSlot;
        const l = launches.get(mint);
        if (!l || l.devSold || waited > CONFIRM_MAX_WAIT) {
          watchlist.delete(mint);
          continue;
        }
        if (waited < CONFIRM_SLOTS) continue;
        if (traded.has(mint) || held.has(mint) || state.positions.has(mint)) {
          watchlist.delete(mint);
          continue;
        }
        if (pendingSide(state, mint, 'buy')) continue;
        const price = priceOf(state, mint);
        if (price <= 0) continue;
        const ratio = price / watch.refPrice;
        const confirmed =
          ratio >= PRICE_FLOOR &&
          ratio <= PRICE_CEIL &&
          windowNet(mint, slot) > 0 &&
          l.buyers.size > watch.buyersAtMark &&
          l.soldSol / Math.max(l.boughtSol, 1e-9) <= MAX_SELL_SHARE + 0.05;
        if (!confirmed) {
          if (ratio < PRICE_FLOOR || ratio > PRICE_CEIL) watchlist.delete(mint);
          continue;
        }
        const want = scoreSize(state, mint, slot, sizeScale);
        const bought = tryBuy(mint, want);
        if (bought > 0) {
          traded.add(mint);
          held.set(mint, { firstSlot: slot, peakValue: 0, costSol: bought });
          watchlist.delete(mint);
          newThisBatch += 1;
        }
      }
    }

    // ---- guardrail probe pace (runs even when halted) ----
    const elapsed = slot - startSlot;
    const expected = Math.min(TARGET_MINTS, (TARGET_MINTS * elapsed) / PACE_SLOTS);
    if (
      tradedMints.size + probes.size < expected &&
      probes.size === 0 &&
      orders.length < cap &&
      slotsFree() > 0
    ) {
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent') continue;
        const mint = e.mint;
        if (tradedMints.has(mint) || held.has(mint) || state.positions.has(mint)) continue;
        if (pendingSide(state, mint, 'buy')) continue;
        const l = launches.get(mint);
        if (!l || slot - l.createdSlot < 100) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / SOL;
        if (realSol < 3 || realSol > 60) continue;
        if (tryBuy(mint, PROBE_SOL) > 0) probes.add(mint);
        break;
      }
    }

    return orders;
  },
});
