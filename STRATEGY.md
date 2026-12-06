# Strategy — early leader entry, confirmed short trend, equity brake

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
quantity, at most one waiting order, the peak close since the position
filled, and a per-asset entry-block horizon. Portfolio state: the peak of
total holdings (the equity peak the score's drawdown is measured from), a
whole-book entry-block horizon, and the count of filled trades.

**Entry** (evaluated on an asset's own line, only when fully flat — no live
position above dust size and no waiting order on the candidate):

1. Warmup: the step index must be at least 16. A momentum ranking computed
   from a handful of candles is noise, and the bot's first decision is its
   largest (100% of the book), so it waits for four hours of candles.
2. Neither cooldown is in force: not the equity brake's whole-book sit-out,
   and not the candidate's own post-exit cooldown.
3. The asset must be the *leader*: the greatest trailing-96-candle return
   (close now vs close 96 candles ago, or the whole history early on) among
   ETH, SOL and RAY, and that return must be positive.
4. Short-trend confirmation: the asset's close must sit above the mean of
   its last 8 closes, this one included. The long window says which asset is
   strongest; the short window says it is turning up *now*, not merely up
   over the past day. This replaces the previous version's fresh-high
   trigger, which waited for a new 24-candle high and on the practice window
   entered the same trade 43 steps later for 0.5% less.
5. Then: buy 100% of total holdings. (If the replica's affordability check
   ever clips the size, it steps down in 5-point increments to a 20% floor,
   exactly as the harness would reject an overspend.)

**Exits** (evaluated on the held asset's own line):

1. *Equity brake:* if total holdings have fallen more than 2.0% below the
   equity peak, sell 100% and block new entries for 96 steps. The score is
   final BTC × (1 − worst drawdown), so a gradual slide is doubly expensive:
   it lowers the balance and deepens the multiplier's cut. A book down 2%
   from its peak is a book whose trend call was wrong; the brake stops the
   slide from compounding and refuses to re-enter until a full day has
   passed. (A single violent candle can still gap past the brake before any
   exit can fill at the next open — the brake bounds repeated damage, not
   the first candle of a crash.)
2. *Trailing guard:* if the close is more than 2.2% below the peak close
   since the position filled, sell 100% and block re-entry into that asset
   for 4 steps.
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

Three facts of this market drive the design:

- **Fees dominate busy strategies.** Every round trip costs 0.6% plus the
  adverse selection of next-open fills. Measured on the practice window,
  pooled across all three assets, the average forward return after every
  standard short-horizon signal family (momentum bursts, dips, candle
  streaks, z-scored extremes) is at or below the round-trip fee once the
  market's general drift is subtracted. Churn is the biggest leak; the fix
  is to trade rarely and decisively.
- **Drift is the real edge.** Over a 3-day window the assets drift several
  percent against BTC, unevenly. Being fully invested in the strongest one
  for most of the window captures that drift. Rotating among assets on
  momentum margins, splitting the book, Donchian breakouts and dip-buying
  were all built and graded against this design during development; every
  one scored lower on the practice window, because leadership signals lag
  (the challenger is crowned after its move) and each extra round trip pays
  the fee toll again.
- **Drawdown control must be wide to work, and aimed at slides, not
  candles.** Winning entries in this format hold through intra-move
  pullbacks of ~1–2%. A tight stop exits inside ordinary noise and then
  re-enters worse; a 2.2% give-back from the peak close survives normal
  pullbacks and still cuts a genuine reversal. The 2.0% equity brake sits
  one level up: it never fires in a healthy uptrend (the practice window's
  worst equity drawdown while invested is 1.81%, a single candle), but in a
  window that turns against the book it converts an open-ended slide into a
  bounded ~2% loss and a day of sitting out.

Everything is decided online from candles already seen — no schedule, no
fitted dates or prices — so the same rules run unchanged on the final
window, whatever it contains. The bot is deterministic (no randomness, no
clock, no I/O beyond the protocol lines), answers each line in well under a
millisecond of arithmetic, and keeps only the closes it needs in memory.

## Parameters

| Parameter | Value | Role |
| --- | --- | --- |
| Warmup | 16 steps | no entries before four hours of candles exist |
| Momentum window | 96 candles (24 h) | leader selection; must be positive |
| Confirmation | close > mean of last 8 closes | the leader is turning up now |
| Position size | 100% | one asset, fully invested |
| Trailing guard | −2.2% from peak close | the normal exit |
| Equity brake | −2.0% equity drawdown | emergency exit + 96-step sit-out |
| Post-exit cooldown | 4 steps (per asset) | prevents immediate re-entry whipsaw |
| Fallback | step 150, 20% size | guarantees at least one filled trade |
| Dust threshold | 0.1% of equity | residue positions count as flat |

## Measured on the practice window (1–4 Dec, 288 steps)

Graded locally with the official harness (`grade-local`, process driver):

| | Score | Final BTC | Worst DD | Trades |
| --- | --- | --- | --- | --- |
| This bot | **1.0630** | 1.0826 | 1.81% | 1 |
| Previous version (fresh-high entry) | 1.0635 | 1.0831 | 1.81% | 1 |
| Core design without warmup/brake | 1.0687 | 1.0884 | 1.81% | 1 |
| Momentum baseline (house) | 0.9847 | 0.9962 | 1.16% | 27 |
| Hold baseline (house) | 0.9847 | 0.9847 | 0% | 0 |

The single trade: buy ETH at the step-17 open (the leader from step 16 with
its close above the 8-candle mean), hold to the closing liquidation. The
equity brake never fires on this window — its worst invested drawdown is
the same 1.81% final candle — and the warmup costs 0.6 points of score
versus the unguarded core. Both guards are kept anyway: on the price-
inverted copy of this window the brake improves the score from ≈0.941 to
≈0.955, and across five sub-windows of the practice data the warmed-up
design's worst slice is 0.972 against 0.952 for the core. That robustness,
not the last half-point of practice score, is what the unseen final window
rewards.

## Failure modes, honestly stated

- In a window with no sustained drift — a flat or falling market — the
  leader signal fires rarely, and when counter-trend rallies do trigger
  entries, the trailing guard and the equity brake bound the damage to a
  few percent (in a mirrored, price-inverted copy of the practice window
  the bot scores ≈0.96, versus ≈0.94 for the same design with no brake).
  It cannot manufacture return that the market does not offer; it can only
  refuse to bleed fees.
- A sharp single-candle drop while invested lands in the equity curve
  before any exit can fill at the next open. On the practice window the
  binding drawdown (1.81%) is exactly that: one market-wide candle near the
  end, which no online rule can dodge without also dodging the rally that
  precedes it.
- The parameters are round, robust values, not precise optima: on the
  practice window the result is unchanged for momentum windows 64–128,
  confirmation windows 0–24 and trailing guards 2.0–3.0% (the same single
  trade), which is the point — the design should survive a different
  window, not memorise this one.
