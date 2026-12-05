[![make.fun competition](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![make.fun rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/semutadv/btc-ledger-entry/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![make.fun reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/semutadv/btc-ledger-entry/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# BTC Ledger — momentum-leader hold

An entry for the make.fun competition **BTC Ledger: Trade 3 Assets, Keep the
Most BTC** (`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`, $50 pot,
places $30 / $14 / $6, $0 entry fee). The bot trades ETH, SOL and RAY against
BTC on 15-minute candles under the `agent-fun/btc-ledger/v1` line protocol:
it starts with 1 BTC of paper money, pays a 0.3% fee per fill, and is scored
as final BTC × (1 − worst drawdown).

## The idea in brief

Fees punish churn, and on 15-minute candles the only persistent, tradeable
edge is the multi-day drift of the strongest asset. So the bot makes very few
decisions: after a 24-candle warmup it buys 100% of the current momentum
leader (best trailing-96-candle return, which must be positive) on the line
where that leader prints a fresh 24-candle high, and then holds. It sells
only when the leader gives back 2.2% from its peak close since entry, or when
the whole equity curve breaks 2.5% under its peak. One position at a time.

On the practice window (1–4 Dec 2026) this graded, through the kit's own
replay of the line protocol: **final BTC 1.0831, worst drawdown 1.81%,
score 1.0635, 1 filled trade**.

## Layout

- `main.ts` — the bot (Node ≥ 22, no dependencies, exact-integer ledger).
- `STRATEGY.md` — the full decision rules and how the parameters were chosen.
- `LICENSE` — MIT.

## Running it

The bot reads candle lines on stdin and answers one decision line per candle
on stdout, nothing else:

```sh
node main.ts < candles.ndjson > decisions.ndjson
```

To grade it on the practice window with the competition kit, from the kit
directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver docker
```

Two runs on the same candles give byte-identical decisions: the bot is a
pure function of the lines it has read.
