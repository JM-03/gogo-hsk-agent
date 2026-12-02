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
  // Stop-losses hit today, per pair — the loss brake (2 Dec 2026) stops
  // opening NEW trades on a pair after 2 stop-losses in one day, so a
  // trending pool cannot stack SL after SL at 30-min intervals. Exits are
  // never blocked; the counter resets with the day (see loadRiskState).
  slToday: Record<string, number>;
}

export function freshState(): RiskState {
  return { killed: false, killReason: null, dayPnlUsdt: 0, exposureUsdt: 0, tradesToday: 0, slToday: {} };
}

/** Loss brake: true once a pair has hit `limit` stop-losses today. */
export function lossBrakeHit(state: RiskState, pair: string, limit = 2): boolean {
  return (state.slToday?.[pair] ?? 0) >= limit;
}

/** Load user-adjustable limits from risk-config.json; falls back to defaults.
 * The chat UI writes this file via the server — the loop re-reads it EVERY
 * cycle, so a limit change applies within 30s without restarting the loop.
 * Hard cap: maxTradeUsdt is clamped to 25 — the on-chain TradeJournal enforces
 * the same $25 cap, so the UI can never set a limit the contract would reject. */
export function loadRiskConfig(readFile: (p: string) => string | null, configPath: string): RiskConfig {
  try {
    const raw = readFile(configPath);
    if (!raw) return DEFAULT_RISK;
    const j = JSON.parse(raw) as Partial<RiskConfig>;
    const cfg = { ...DEFAULT_RISK, ...j };
    cfg.maxTradeUsdt = Math.min(Math.max(1, cfg.maxTradeUsdt), 25);
    cfg.dailyLossLimitUsdt = Math.min(Math.max(5, cfg.dailyLossLimitUsdt), 500);
    cfg.maxExposureUsdt = Math.min(Math.max(cfg.maxTradeUsdt, cfg.maxExposureUsdt), 500);
    cfg.maxSlippageBps = Math.min(Math.max(50, cfg.maxSlippageBps), 500);
    return cfg;
  } catch { return DEFAULT_RISK; }
}

export interface PersistedRiskState extends RiskState {
  date: string; // YYYY-MM-DD (UTC) — day P&L resets at midnight
}

export function loadRiskState(readFile: (p: string) => string | null, statePath: string): PersistedRiskState {
  const today = new Date().toISOString().slice(0, 10);
  const fresh = (): PersistedRiskState => ({ ...freshState(), date: today });
  try {
    const raw = readFile(statePath);
    if (!raw) return fresh();
    const j = JSON.parse(raw) as PersistedRiskState;
    if (j.date !== today) {
      // New day: keep the kill switch if a human set it, reset the daily counters.
      return { ...fresh(), killed: !!j.killed, killReason: j.killReason ?? null };
    }
    return { ...fresh(), ...j, date: today };
  } catch { return fresh(); }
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
