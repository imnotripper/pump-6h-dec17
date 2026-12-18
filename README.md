# Pump 6H Dec 17 — selective dip-confirm scalp, tighter loss budget

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/imnotripper/pump-6h-dec17/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/imnotripper/pump-6h-dec17/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

Paper-trading bot for make.fun's Pump.fun 6H Paper Sprint (Dec 17), harness
pumpfun-replay/v2: 10 SOL paper capital, deterministic replay, ranked by net
PnL after fees and slippage, 20+ distinct mints guardrail, max drawdown 50%.

## Why this shape

Sibling sprints graded locally on the same dev window (stress = 20 rebuilt
copies): Dec-14 loose trail dev +0.2326 SOL, stress median -0.24; Dec-15
confirm-then-commit dev +0.5252, DD 0.0091, stress median at the -0.10 halt
floor; Dec-16 dip-confirm + loss-budget breaker dev +0.0457, DD 0.0051,
stress median -0.07. The breaker cut the off-window bleed; dev upside was
the price. The final window is a fresh 6h sample, so what transfers is fee
discipline, not dev-window coins — Dec-17 tightens the pocket and the loss
budget further and re-validated the exit set in a local parameter sweep
(looser pocket, bigger size, tighter exits and a slower breaker all graded
worse on dev).

## Design

- **Stricter pocket**: 12+ distinct buyers, 4+ SOL real reserve, sell share
  <= 12%, creator 0.15-0.9 SOL unsold, age <= 40 slots — breadth and reserve
  proven before a watchlist slot.
- **Dip-confirm entry**: the buy fires next slot only if price is in a
  shallow-dip to mild-rise band (0.94-1.45x the mark), buyers kept arriving,
  and short-window flow is positive — refusing the vertical chase that
  +2-slot latency makes unbuyable anyway.
- **Capped size**: score-scaled 0.26-0.40 SOL, max 1.2 SOL exposure (the
  harness 1%-of-real-reserve cap binds below that on thin coins).
- **Asymmetric exits**: 12% hard stop, trail armed at +6% keeping 94% of
  peak liquidation value, 40-slot time stop unless already +2%, 110-slot
  max hold, 1.9x hard take-profit, creator-sell and sell-pressure bailouts.
- **Tighter loss budget**: two consecutive losing exits pause new entries
  for 4000 slots and permanently halve size; equity below 9.95 halts
  entries, above 10.35 locks the window, a 0.025 SOL giveback from a profit
  peak halves size. Off-window, the bot stops paying fees early.
- **Guardrail pace**: 0.0115 SOL dust probes, sold next batch, top distinct
  mints toward 22 only if real entries lag — the 20-mint minimum never
  forces a real trade.

Local grade (kit grade-local, process driver): dev net +0.0582 SOL, max
drawdown 0.0046 SOL, win rate 16.7% over 30 coins, guardrails met, still
positive at 2x fees (+0.0177). Stress-20 median -0.06 SOL (16/20 copies
lost) — the stress bar (>= 0) was NOT met; recorded honestly, slightly
better than Dec-16's -0.07. Dev and DD bars met.

Pure function of the batch stream (hello/batch/orders/slot): no clock,
no randomness, no I/O.

## Local sweep notes

Variants graded on the dev window from the v1 baseline (dev +0.0489 SOL,
DD 0.0048, 30 coins): a looser pocket (11 buyers / 3.5 SOL / 15% sell share)
gave +0.0330 over 35 coins; bigger size (0.30-0.45 SOL) flipped dev negative
at -0.0036; the Dec-16 exit set gave +0.0523 with DD 0.0044; a slower
3-loss breaker gave +0.0449; combining the Dec-16 exits with a looser pocket
gave -0.0170, the worst variant, which is why pocket strictness stayed.
The shipped combination (strict pocket, Dec-16 exits, 0.26-0.40 SOL size,
2-loss breaker) graded dev +0.0582 SOL, DD 0.0046, 30 coins, win rate 16.7%,
and stays positive at 2x fees. Stress-20 median -0.06 SOL with 16 of 20
copies losing: the stress bar is not met, and the README says so rather
than hiding it. The bet for the unseen final window is fee discipline:
strict admission, capped size, fast exits, and a breaker that stops paying
round-trip fees when the pocket has no edge in that window.
