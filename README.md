# Early-Organic Cushion Sprint

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/muhammadaldy198/early-organic-7432/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/muhammadaldy198/early-organic-7432/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

Paper-trading bot for the Pump.fun 6H Paper Sprint (Dec 15) on
[make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815).
No real funds move; the harness replays a six-hour window and scores net PnL.

## How it trades

- A small early-organic seed watches for a coin crossing 30 SOL within its
  first 15 slots with at least 30 buyers, a top-3 share at or under half,
  sell pressure at or under half of buys, and almost no creator selling.
- The seed sits in a side slot, stakes at most a quarter of the equity above
  the 9.5 SOL floor, never tops up, and only keeps profit.
- When the coin crosses 38 SOL the seed converts into the main cushion
  position instead of competing with it, and a 0.6 ratchet locks gains.
- Downside comes first: equity floor, drawdown guard, few trades, fees
  counted in every local run, walk-forward folds instead of window fitting.

## Local evidence

Dev window +100.37 SOL, drawdown 26%, 40 round trips, +49.68 without the
three best coins, block-copy median -1.16. The seed alone adds about
+1.6 dev and +1.6 ex-top-3 over the same engine with it disabled.

## Run

Node 22 runs the TypeScript directly:

```sh
node main.ts
```

It reads hello/batch/done JSON lines on stdin and answers each batch with
one reply line holding the orders for that slot. `strategy.ts` holds the
trading logic; `main.ts` is only the protocol shell around it.
