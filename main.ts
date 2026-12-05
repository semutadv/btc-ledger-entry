// BTC Ledger bot — agent-fun/btc-ledger/v1 line protocol.
//
// Strategy in one paragraph: after a warmup, go all-in on the single asset with the
// strongest trailing momentum (the "leader") at the moment it prints a fresh trailing
// high, then simply hold it. Leave only when the leader gives back 2.2% from the peak
// close seen since entry (the trailing guard), or when the whole equity curve breaks
// 2.5% under its peak (the catastrophe guard, which also parks the bot for 48 steps).
// One position at a time, very few trades: at a 0.3% fee per side, churn is the
// biggest leak, and on 15-minute candles the only persistent edge is the multi-day
// drift of the strongest asset. A last-resort fallback keeps the entry valid: if no
// trade has filled by step 150, it buys the current leader at the minimum size.
// See STRATEGY.md for the full rule set and the reasoning behind it.
//
// The bot keeps an exact integer replica of the harness ledger (BigInt pBTC amounts),
// so every sizing decision is made against the same balances the harness will use.

import { createInterface } from "node:readline";

const PBTC = 1000000000000n; // 1 BTC in pBTC; also the per-unit quantity scale (10^12)
const STEP_MS = 900000; // 15 minutes between candle closes
const FEE_NUM = 9970n; // a fill keeps 9970/10000 of the gross (0.3% fee)
const FEE_DEN = 10000n;
const ASSETS = ["ETH", "SOL", "RAY"]; // traded universe, in the order lines arrive

const WARM = 24; // candles per asset before any entry is considered
const HI_WIN = 24; // fresh-high window for entries
const SCORE_WIN = 96; // trailing-momentum window (24 hours of candles)
const GB_NUM = 978n; // give-back exit: close < peak * 978/1000, i.e. -2.2%
const RATIO_DEN = 1000n;
const DUST_NUM = 1n; // a position worth <= 1/1000 of equity is dust, treated as flat
const CATA_NUM = 975n; // catastrophe guard: equity < peak equity * 975/1000, i.e. -2.5%
const CATA_CD = 48; // steps to sit out after a catastrophe exit
const EXIT_CD = 6; // steps to sit out after a give-back exit
const FALLBACK_STEP = 150; // step by which a minimum-size trade must have filled
const FALLBACK_PCT = 20; // the minimum order size the protocol allows

function afterFee(x: bigint): bigint {
  return (x * FEE_NUM) / FEE_DEN;
}

function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / PBTC;
}

type Side = "buy" | "sell";

interface Pending {
  side: Side;
  amount: bigint; // buy: pBTC to spend; sell: quantity to sell
  t: number; // close time (ms) of the candle the order was decided on
}

interface Decision {
  action: "hold" | "buy" | "sell";
  pct?: number;
}

const HOLD: Decision = { action: "hold" };

// ---- exact ledger replica -------------------------------------------------

let btc = PBTC;
const qty = new Map<string, bigint>();
const latest = new Map<string, bigint>();
const pending = new Map<string, Pending>();

function equity(): bigint {
  let e = btc;
  for (const a of ASSETS) {
    const q = qty.get(a) ?? 0n;
    const p = latest.get(a);
    if (q > 0n && p !== undefined) e += valueOf(q, p);
  }
  return e;
}

function isLive(a: string): boolean {
  const q = qty.get(a) ?? 0n;
  const p = latest.get(a);
  if (q <= 0n || p === undefined) return false;
  return valueOf(q, p) * RATIO_DEN > equity() * DUST_NUM;
}

// Apply this asset's waiting order at this candle's open, if it fills now.
// An order fills only at the immediately following step; if the asset skipped
// that step the harness rejects the order, and so does this replica.
function applyPending(a: string, t: number, open: bigint): boolean {
  const p = pending.get(a);
  if (p === undefined) return false;
  pending.delete(a);
  if (t !== p.t + STEP_MS || open <= 0n) return false;
  if (p.side === "buy") {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q <= 0n) return false;
    btc -= p.amount;
    qty.set(a, (qty.get(a) ?? 0n) + q);
    return true;
  }
  const gross = valueOf(p.amount, open);
  btc += afterFee(gross);
  qty.set(a, (qty.get(a) ?? 0n) - p.amount);
  return true;
}

function placeBuy(a: string, pct: number, t: number): Decision {
  const e = equity();
  let want = (e * BigInt(pct)) / 100n;
  let reserved = 0n;
  for (const p of pending.values()) if (p.side === "buy") reserved += p.amount;
  if (want > btc - reserved) {
    if (e <= 0n) return HOLD;
    let p2 = Number(((btc - reserved) * 100n) / e);
    if (p2 < 20) return HOLD;
    p2 = Math.floor(p2 / 5) * 5;
    if (p2 < 20) return HOLD;
    pct = p2;
    want = (e * BigInt(pct)) / 100n;
  }
  pending.set(a, { side: "buy", amount: want, t });
  return { action: "buy", pct };
}

function placeSell(a: string, pct: number, t: number): Decision {
  const p = latest.get(a);
  const q0 = qty.get(a) ?? 0n;
  if (p === undefined || p <= 0n || q0 <= 0n) return HOLD;
  const want = (equity() * BigInt(pct)) / 100n;
  let q = (want * PBTC) / p;
  if (q > q0) q = q0;
  if (q <= 0n) return HOLD;
  pending.set(a, { side: "sell", amount: q, t });
  return { action: "sell", pct };
}

// ---- strategy state --------------------------------------------------------

const closes = new Map<string, bigint[]>(); // per asset, in arrival order
const peakClose = new Map<string, bigint>(); // peak close since the position filled
let peakEquity = PBTC; // highest total holdings seen so far (the score's peak)
let filledTrades = 0; // fills of our own orders (the closing sale does not count)
let stepIdx = -1; // index of the current step, counted by distinct close times
let lastT = -1; // close time of the previous line
let coolUntil = -1; // entries are blocked while stepIdx <= coolUntil

function history(a: string): bigint[] {
  let h = closes.get(a);
  if (h === undefined) {
    h = [];
    closes.set(a, h);
  }
  return h;
}

// Trailing momentum as an exact fraction last/base (no floats anywhere).
function momentum(a: string): { last: bigint; base: bigint } | null {
  const h = closes.get(a) ?? [];
  if (h.length < 8) return null;
  const w = Math.min(SCORE_WIN, h.length - 1);
  return { last: h[h.length - 1], base: h[h.length - 1 - w] };
}

// The leader is the asset with the greatest momentum fraction; ties keep the
// earlier asset in line order (strict >), matching a plain argmax scan.
function leader(): string | null {
  let best: string | null = null;
  let bestM: { last: bigint; base: bigint } | null = null;
  for (const a of ASSETS) {
    const m = momentum(a);
    if (m === null) return null; // not enough history yet on some asset
    if (bestM === null || m.last * bestM.base > bestM.last * m.base) {
      best = a;
      bestM = m;
    }
  }
  return best;
}

function decide(asset: string, t: number, open: bigint, close: bigint): Decision {
  if (t !== lastT) {
    stepIdx++;
    lastT = t;
  }
  const preQty = qty.get(asset) ?? 0n;
  const filled = applyPending(asset, t, open);
  if (filled) {
    filledTrades++;
    if (preQty === 0n && (qty.get(asset) ?? 0n) > 0n) {
      peakClose.set(asset, close); // a fresh position: the guard tracks from here
    }
  }
  latest.set(asset, close);
  const h = history(asset);
  h.push(close);
  if (isLive(asset)) {
    const pk = peakClose.get(asset) ?? close;
    if (close > pk) peakClose.set(asset, close);
  }
  const eq = equity();
  if (eq > peakEquity) peakEquity = eq;
  const breached = eq * RATIO_DEN < peakEquity * CATA_NUM;

  // Exits, on the held asset's own line only.
  if (isLive(asset)) {
    if (breached) {
      coolUntil = Math.max(coolUntil, stepIdx + CATA_CD);
      return placeSell(asset, 100, t);
    }
    const pk = peakClose.get(asset) ?? close;
    if (close * RATIO_DEN < pk * GB_NUM) {
      coolUntil = Math.max(coolUntil, stepIdx + EXIT_CD);
      return placeSell(asset, 100, t);
    }
    return HOLD;
  }

  // Entries: one position at a time, nothing else waiting to buy, no cooldown.
  if (stepIdx <= coolUntil) return HOLD;
  for (const b of ASSETS) {
    if (b === asset) continue;
    if (isLive(b)) return HOLD;
    const pb = pending.get(b);
    if (pb !== undefined && pb.side === "buy") return HOLD;
  }
  const lead = leader();
  if (lead === null) return HOLD;
  // Validity fallback: an entry with no filled trade ranks below every entry
  // that traded, so late in a window where the main signal never fired, take
  // the minimum-size position in the current leader instead.
  if (filledTrades === 0 && stepIdx >= FALLBACK_STEP) {
    if (lead !== asset) return HOLD;
    return placeBuy(asset, FALLBACK_PCT, t);
  }
  if (h.length <= HI_WIN || h.length < WARM) return HOLD;
  if (lead !== asset) return HOLD;
  const m = momentum(asset);
  if (m === null || m.last <= m.base) return HOLD; // momentum must be positive
  let hi = 0n;
  for (let i = h.length - HI_WIN; i < h.length; i++) if (h[i] > hi) hi = h[i];
  if (close < hi) return HOLD; // must be printing a fresh trailing high
  return placeBuy(asset, 100, t);
}

// ---- line protocol -----------------------------------------------------------

const rl = createInterface({ input: process.stdin, terminal: false });

rl.on("line", (line: string) => {
  let out = '{"action":"hold"}';
  try {
    const cd = JSON.parse(line) as {
      asset: string;
      t: number;
      open: string;
      close: string;
    };
    const d = decide(cd.asset, cd.t, BigInt(cd.open), BigInt(cd.close));
    out =
      d.action === "hold"
        ? '{"action":"hold"}'
        : JSON.stringify({ action: d.action, pct: d.pct });
  } catch {
    out = '{"action":"hold"}'; // a malformed line still gets exactly one answer
  }
  process.stdout.write(out + "\n");
});
