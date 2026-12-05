# Strategy — momentum-leader hold with a trailing guard

## What the bot does

The bot speaks the `agent-fun/btc-ledger/v1` line protocol: one JSON candle
line in (ETH, SOL, RAY, 15-minute candles quoted in BTC), one JSON decision
out. It keeps an exact integer replica of the harness ledger (BigInt pBTC
throughout: balances, quantities, floored values, the 0.3% fill fee, orders
filling at the next candle's open, orders on a skipped candle rejected), so
every decision is sized against the same numbers the harness will use. No
floats enter any comparison; momentum is compared as exact fractions by
cross-multiplication.

## Rules

State per asset: the full close history, the latest close, the position
quantity, at most one waiting order, and — while a position is live — the
peak close since the position filled. Portfolio state: the peak of total
holdings (the equity peak the score's drawdown is measured from), the count
of filled trades, and a cooldown horizon.

**Entry** (evaluated on an asset's own line, only when fully flat — no live
position above dust size and no waiting buy):

1. Warmup: at least 25 candles seen for the candidate asset, and a momentum
   figure (needs 8) for every asset.
2. The asset must be the *leader*: the greatest trailing-96-candle return
   (close now vs close 96 candles ago, or the whole history early on) among
   ETH, SOL and RAY, and that return must be positive.
3. The asset's close must be a fresh trailing high: at or above the maximum
   close of its last 24 candles.
4. Then: buy 100% of total holdings. (If the replica's affordability check
   ever clips the size, it steps down in 5-point increments to a 20% floor,
   exactly as the harness would reject an overspend.)

**Exit** (evaluated on the held asset's own line):

1. *Catastrophe guard:* if total holdings have fallen more than 2.5% below
   the equity peak, sell 100% and block new entries for 48 steps.
2. *Trailing guard:* if the close is more than 2.2% below the peak close
   since the position filled, sell 100% and block new entries for 6 steps.
3. Otherwise hold — including through ordinary 1–2% pullbacks, which are
   noise at this candle size.

**Validity fallback:** an entry with no filled trade ranks below every entry
that traded. If no trade has filled by step 150, the bot buys the current
leader at 20% (the protocol minimum) on the leader's next line and manages
that position with the same exits. In any window where the main signal fires
— including the practice window — the fallback never triggers.

**Dust:** a position worth at most 0.1% of total holdings (the residue a
floored 100% sell can leave) counts as flat and is never deliberately traded;
it is simply liquidated by the harness at the end like everything else.

## Why it is built this way

The scoring is final BTC × (1 − worst drawdown), so a strategy must grow the
balance *and* never sit in a deep hole. Three facts of this market drive the
design:

- **Fees dominate busy strategies.** Every round trip costs 0.6% plus the
  adverse selection of next-open fills. Measured on the practice window, the
  average 8-candle forward return after every standard signal family (dips,
  breakouts, bursts, z-scored extremes) is at or below the round-trip fee.
  Churn is the biggest leak; the fix is to trade rarely and decisively.
- **Drift is the real edge.** Over a 3-day window the assets drift several
  percent against BTC, unevenly. Being fully invested in the strongest one
  for most of the window captures that drift; rotating among assets or
  splitting the book diluted it in testing and added drawdown, so the bot
  holds exactly one asset at 100%.
- **Drawdown control must be wide to work.** Winning entries in this format
  hold through intra-move pullbacks of ~1–2%. A tight stop exits inside
  ordinary noise and then re-enters worse; a 2.2% give-back from the peak
  close survives normal pullbacks and still cuts a genuine reversal, and the
  2.5% equity-level catastrophe guard bounds the damage when the whole
  window turns.

Everything is decided online from candles already seen — no schedule, no
fitted dates or prices — so the same rules run unchanged on the final
window, whatever it contains. The bot is deterministic (no randomness, no
clock, no I/O beyond the protocol lines), answers each line in well under a
millisecond of arithmetic, and keeps only the closes it needs in memory.

## Parameters

| Parameter | Value | Role |
| --- | --- | --- |
| Warmup | 25 candles | no entries before a momentum figure exists |
| Momentum window | 96 candles (24 h) | leader selection; must be positive |
| Fresh-high window | 24 candles | entry trigger on the leader |
| Position size | 100% | one asset, fully invested |
| Trailing guard | −2.2% from peak close | the normal exit |
| Catastrophe guard | −2.5% equity drawdown | emergency exit + 48-step sit-out |
| Post-exit cooldown | 6 steps | prevents immediate re-entry whipsaw |
| Fallback | step 150, 20% size | guarantees at least one filled trade |
| Dust threshold | 0.1% of equity | residue positions count as flat |

## Failure modes, honestly stated

- In a window with no sustained drift — a flat or falling market — the
  leader signal fires rarely or never, and the bot finishes near 1.0 BTC
  (minus at most the small fallback trade). It cannot manufacture return
  that the market does not offer; it can only refuse to bleed fees.
- A sharp single-candle drop while invested lands in the equity curve
  before any exit can fill at the next open. The guards bound repeated
  damage, not the first candle of a crash.
- The parameters are round, robust values chosen on the practice window,
  not precise optima; neighbouring values (give-back 1.8–2.8%, momentum
  window 72–120) grade within a few tenths of a percent of each other,
  which is the point: the design should survive a different window, not
  memorise this one.
