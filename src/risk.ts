// Risk engine — hard limits, checked BEFORE any trade. Ported from Elgi's MT5 EA
// (0.5% risk per trade, demo-only lock) + Flow/Avow on-chain caps.
// A kill switch stops ALL trading until a human re-arms it.

export interface RiskConfig {
  maxTradeUsdt: number;     // default 25
  dailyLossLimitUsdt: number; // default 50
  maxExposureUsdt: number;  // default 150
  maxSlippageBps: number;   // default 250 (2.5%)
}

export const DEFAULT_RISK: RiskConfig = {
  maxTradeUsdt: Number(process.env.MAX_TRADE_USDT || 25),
  dailyLossLimitUsdt: Number(process.env.DAILY_LOSS_LIMIT_USDT || 50),
  maxExposureUsdt: Number(process.env.MAX_EXPOSURE_USDT || 150),
  maxSlippageBps: 250,
};

export interface RiskState {
  killed: boolean;
  killReason: string | null;
  dayPnlUsdt: number;
  exposureUsdt: number;
  tradesToday: number;
}

export function freshState(): RiskState {
  return { killed: false, killReason: null, dayPnlUsdt: 0, exposureUsdt: 0, tradesToday: 0 };
}

export function kill(state: RiskState, reason: string): void {
  state.killed = true; state.killReason = reason;
}

export function rearm(state: RiskState): void {
  state.killed = false; state.killReason = null;
}

/** Returns null when the trade is allowed, else the blocking reason. */
export function checkTrade(
  state: RiskState, cfg: RiskConfig,
  sizeUsdt: number, expectedSlippageBps: number,
): string | null {
  if (state.killed) return `KILL SWITCH ON: ${state.killReason ?? "manual"}`;
  if (sizeUsdt > cfg.maxTradeUsdt) return `size $${sizeUsdt} > max trade $${cfg.maxTradeUsdt}`;
  if (state.dayPnlUsdt <= -cfg.dailyLossLimitUsdt) return `daily loss limit hit ($${state.dayPnlUsdt.toFixed(2)} <= -$${cfg.dailyLossLimitUsdt})`;
  if (state.exposureUsdt + sizeUsdt > cfg.maxExposureUsdt) return `exposure $${state.exposureUsdt + sizeUsdt} > max $${cfg.maxExposureUsdt}`;
  if (expectedSlippageBps > cfg.maxSlippageBps) return `slippage ${expectedSlippageBps} bps > max ${cfg.maxSlippageBps} bps`;
  return null;
}

/** After a trade settles: update P&L; auto-kill if the daily loss limit is breached. */
export function settle(state: RiskState, cfg: RiskConfig, pnlUsdt: number, sizeUsdt: number, stillOpen: boolean): void {
  state.dayPnlUsdt += pnlUsdt;
  state.tradesToday += 1;
  state.exposureUsdt = stillOpen ? state.exposureUsdt + sizeUsdt : Math.max(0, state.exposureUsdt - sizeUsdt);
  if (state.dayPnlUsdt <= -cfg.dailyLossLimitUsdt) kill(state, `daily loss limit -$${cfg.dailyLossLimitUsdt} hit`);
}
