// Strategy — ported from Elgi's MT5 EA (V103/V104: EMA trend + ADX filter, ATR SL/TP)
// plus a spread-revert sleeve vs CEX fair value (the only signal proven to work
// on thin HSKSwap pools — Avow's naive bot lost $39.33 / 201 trades in 30 days
// after the 0.60% round-trip fee, so the edge bar is HIGH and most signals are REJECTED).

export interface Candle { close: number; }

export function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0];
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

/** ADX-style trend filter (closes-only proxy, NOT Wilder ADX): returns +DI,
 -DI, ADX of the last bar. Needs >= 2*period closes; directional movement is
 approximated from closes only — the agent samples one price per 30 s and has
 no high/low data. Note: the |spot - TWAP| spike guard in decide() is skipped
 when TWAP is unavailable (null), so a fresh pool with no TWAP data is not
 blocked by a guard that cannot be computed. */
export function adx(closes: number[], period = 14): { plusDI: number; minusDI: number; adx: number } {
  const ups: number[] = [0]; const downs: number[] = [0];
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ups.push(Math.max(d, 0)); downs.push(Math.max(-d, 0));
  }
  const wilder = (xs: number[]) => {
    let s = xs.slice(0, period).reduce((a, b) => a + b, 0);
    for (let i = period; i < xs.length; i++) s = s - s / period + xs[i];
    return s;
  };
  const atr = closes.slice(1).map((c, i) => Math.abs(c - closes[i])).reduce((a, b) => a + b, 0) / Math.max(closes.length - 1, 1) || 1;
  const plusDI = (wilder(ups) / period / atr) * 100;
  const minusDI = (wilder(downs) / period / atr) * 100;
  const dx = Math.abs(plusDI - minusDI) / Math.max(plusDI + minusDI, 1e-9) * 100;
  return { plusDI, minusDI, adx: dx };
}

export function atr(closes: number[], period = 14): number {
  if (closes.length < 2) return 0;
  const trs = closes.slice(1).map((c, i) => Math.abs(c - closes[i]));
  const n = Math.min(period, trs.length);
  return trs.slice(-n).reduce((a, b) => a + b, 0) / n;
}

export type SignalSide = "BUY" | "SELL" | "NONE";
export interface Signal {
  side: SignalSide;
  reason: string;
  edgeBps: number; // expected edge over costs, basis points
  stopLoss: number | null;
  takeProfit: number | null;
}

export interface StrategyInput {
  closes: number[];        // pool TWAP/spot series, oldest -> newest
  spot: number;            // current pool price (USDT per base)
  twap5m: number | null;   // 5-min TWAP; null => no TWAP confirmation
  fairValue: number | null;// CEX price (CoinGecko/Gate), same units
  roundTripFeeBps?: number;// default 60
  gasUsd?: number;         // default 0.04
  tradeSizeUsd?: number;   // default 25
}

const MIN_ADX = 20;        // MT5 EA: ADX filter — no trend, no trade
const EMA_FAST = 9;
const EMA_SLOW = 21;

/**
 * Decide a signal. Two sleeves (either can fire):
 * A. Trend sleeve (MT5 EA): EMA9 vs EMA21 + ADX >= 20, in the direction of
 *    the pool-vs-fair-value gap.
 * B. Spread sleeve (Avow/Flow pattern): a LARGE gap alone can fire even
 *    without a trend — testnet pools barely trade, so prices sit flat and
 *    ADX stays ~0 forever; gating everything on ADX would mean the agent
 *    never trades on a stale pool. The bar is higher here (gap must beat
 *    costs + 300 bps) and the spike guard + TWAP still apply.
 * Both sleeves require: no spike (|spot - TWAP5m| <= 100 bps), edge
 * beating costs (fee 60 bps + gas/tradeSize + slippage buffer 25 bps),
 * and no momentum against the trade (2 Dec 2026: never SELL into a
 * rising pool, never BUY into a falling one — the 2 Dec spike cost 3
 * stop-losses in a row selling a pool that rose 78k -> 86k).
 * Otherwise NONE with a reason — most ticks end here, by design.
 */
export function decide(input: StrategyInput): Signal {
  const feeBps = input.roundTripFeeBps ?? 60;
  const gasUsd = input.gasUsd ?? 0.04;
  const size = input.tradeSizeUsd ?? 25;
  const costBps = feeBps + 25 + (gasUsd / size) * 10000;
  const { closes, spot, twap5m, fairValue } = input;

  if (closes.length < EMA_SLOW + 2) return { side: "NONE", reason: "not enough price history", edgeBps: 0, stopLoss: null, takeProfit: null };

  if (twap5m !== null && Math.abs(spot - twap5m) / twap5m > 0.01) {
    return { side: "NONE", reason: `spot deviates from TWAP5m by ${(Math.abs(spot - twap5m) / twap5m * 10000).toFixed(0)} bps > 100 (spike, reject)`, edgeBps: 0, stopLoss: null, takeProfit: null };
  }

  const eFast = ema(closes, EMA_FAST); const eSlow = ema(closes, EMA_SLOW);
  const last = closes.length - 1;
  const trendUp = eFast[last] > eSlow[last];
  const { adx: adxVal } = adx(closes);

  // ATR SL/TP (MT5 EA: 1.5x / 2x). Flat pool => ATR 0 => fall back to 0.25%
  // of spot (tightened 1 Dec 2026 on Elgi's order: TP 0.5% / SL 0.375% for
  // NEW positions, so they close sooner on flat pools; open positions keep
  // the levels stored in live-state.json).
  // FLOOR (2 Dec 2026): a tiny-but-nonzero ATR is worse than ATR 0 — on
  // 30 Nov the closes history had ATR ~$5.58 on a $78k pool, so the TP sat
  // only $11 below entry and trade #4 "won" +$0.025 on a 0.1% wiggle. The
  // step is never smaller than 0.25% of spot, so TP/SL are always at least
  // 0.5% / 0.375% away — a win must at least be a real move.
  const a = atr(closes);
  const step = Math.max(a, spot * 0.0025);
  const sl = step * 1.5; const tp = step * 2.0;

  if (fairValue === null) {
    return { side: "NONE", reason: "no fair-value feed (CEX unreachable)", edgeBps: 0, stopLoss: null, takeProfit: null };
  }
  const gapBps = ((fairValue - spot) / spot) * 10000; // +ve: pool cheap vs fair value
  // Momentum filter (2 Dec 2026): never trade INTO a fast move. The 2 Dec
  // spike cost 3 stop-losses in a row — the pool rose 78k -> 86k while the
  // spread sleeve kept selling the gap vs fair value. A gap is a reason to
  // trade only once the move has stalled: if spot sits >200 bps above the
  // oldest close in the ~50-min window (100 closes x 30 s), the pool is
  // trending up — wait for the pullback instead of selling into the rise
  // (and symmetrically, never BUY into a falling pool).
  const MOMENTUM_BPS = 200;
  const trendBps = closes.length >= 10 ? ((spot - closes[0]) / closes[0]) * 10000 : 0;
  const momentumBlock = (side: "BUY" | "SELL"): string | null => {
    if (side === "SELL" && trendBps > MOMENTUM_BPS) return `pool trending up +${trendBps.toFixed(0)} bps/50min — no SELL into a rising pool`;
    if (side === "BUY" && trendBps < -MOMENTUM_BPS) return `pool trending down ${trendBps.toFixed(0)} bps/50min — no BUY into a falling pool`;
    return null;
  };
  const none = (reason: string): Signal => ({ side: "NONE", reason, edgeBps: 0, stopLoss: null, takeProfit: null });
  // Sleeve B — strong spread alone (no trend needed): pool far above fair
  // value => SELL the base; pool far below => BUY. Bar: costs + 300 bps.
  const strongBar = costBps + 300;
  if (gapBps > strongBar) {
    const mb = momentumBlock("BUY");
    if (mb) return none(mb);
    return { side: "BUY", reason: `spread sleeve: pool ${gapBps.toFixed(0)} bps below fair value (bar ${strongBar.toFixed(0)}), edge ${(gapBps - costBps).toFixed(0)} bps`, edgeBps: gapBps - costBps, stopLoss: spot - sl, takeProfit: spot + tp };
  }
  if (-gapBps > strongBar) {
    const mb = momentumBlock("SELL");
    if (mb) return none(mb);
    return { side: "SELL", reason: `spread sleeve: pool ${(-gapBps).toFixed(0)} bps above fair value (bar ${strongBar.toFixed(0)}), edge ${(-gapBps - costBps).toFixed(0)} bps`, edgeBps: -gapBps - costBps, stopLoss: spot + sl, takeProfit: spot - tp };
  }
  // Sleeve A — trend + gap.
  if (adxVal < MIN_ADX) return { side: "NONE", reason: `ADX ${adxVal.toFixed(1)} < ${MIN_ADX} (no trend) and gap ${gapBps.toFixed(0)} bps below strong bar ${strongBar.toFixed(0)}`, edgeBps: 0, stopLoss: null, takeProfit: null };
  if (trendUp && gapBps > costBps) {
    const mb = momentumBlock("BUY");
    if (mb) return none(mb);
    return { side: "BUY", reason: `trend up + pool ${gapBps.toFixed(0)} bps below fair value, edge ${(gapBps - costBps).toFixed(0)} bps over costs`, edgeBps: gapBps - costBps, stopLoss: spot - sl, takeProfit: spot + tp };
  }
  if (!trendUp && -gapBps > costBps) {
    const mb = momentumBlock("SELL");
    if (mb) return none(mb);
    return { side: "SELL", reason: `trend down + pool ${(-gapBps).toFixed(0)} bps above fair value, edge ${(-gapBps - costBps).toFixed(0)} bps over costs`, edgeBps: -gapBps - costBps, stopLoss: spot + sl, takeProfit: spot - tp };
  }
  return { side: "NONE", reason: `gap ${gapBps.toFixed(0)} bps does not beat costs ${costBps.toFixed(0)} bps`, edgeBps: 0, stopLoss: null, takeProfit: null };
}
