import * as fs from "fs";
import * as path from "path";
import { CHAINS, FEE_TIER } from "./config";
import { HskSwap } from "./hskswap";
import { decide } from "./strategy";
import { checkTrade, DEFAULT_RISK, freshState } from "./risk";
import { fairValue } from "./price";

// Paper mode: poll pool spot + TWAP + CEX fair value, log the decision, NEVER trade.
// Usage: npm run paper            (one cycle, then exit)
//        npm run paper:watch      (loop every 30s)
// State is written to state.json for the chat UI (src/server.ts).
const STATE_PATH = path.join(__dirname, "..", "state.json");
const HISTORY_PATH = path.join(__dirname, "..", "history.json");

function loadHistory(): Record<string, number[]> {
  try { return JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8")) as Record<string, number[]>; }
  catch { return {}; }
}
const args = new Set(process.argv.slice(2));
const PAPER = args.has("--paper");
const ONCE = args.has("--once");

async function oneCycle(): Promise<void> {
  const net = CHAINS.testnet;
  const swap = new HskSwap(net.rpc, net.quoter, net.router);
  const history = loadHistory();
  const state = freshState();
  const now = new Date().toISOString();
  const out: Record<string, unknown> = { time: now, network: "hsk-testnet-133", paper: PAPER, pools: [] as unknown[] };

  // tWBTC/tUSDT is the sane testnet pool; tWHSK/tUSDT spot is sane too ($0.087
  // vs real ~$0.08) but both pools go stale between trades — TWAP + CEX
  // confirmation is mandatory, most gaps are rejected.
  const jobs = [
    { name: "tWBTC/tUSDT", pool: net.pools["tWBTC/tUSDT"], dec0: 8, dec1: 6, base: "BTC" as const },
    { name: "tWHSK/tUSDT", pool: net.pools["tWHSK/tUSDT"], dec0: 18, dec1: 6, base: "HSK" as const },
  ];
  for (const j of jobs) {
    try {
      const q = await swap.readPool(j.pool, j.dec0, j.dec1);
      const fv = await fairValue(j.base);
      if (q.spotPrice > 0 && Number.isFinite(q.spotPrice)) {
        const h = (history[j.name] ??= []);
        h.push(q.spotPrice);
        if (h.length > 100) h.shift();
      }
      const closes = history[j.name] ?? [];
      const sig = decide({
        closes: closes.length >= 2 ? closes : [q.spotPrice, q.spotPrice],
        spot: q.spotPrice, twap5m: q.twapPrice, fairValue: fv,
      });
      const blocked = sig.side === "NONE" ? null : checkTrade(state, DEFAULT_RISK, DEFAULT_RISK.maxTradeUsdt, 100);
      const row = {
        pair: j.name, pool: j.pool, spot: q.spotPrice, twap5m: q.twapPrice,
        cardinality: q.observationCardinality, fairValue: fv,
        signal: sig.side, reason: sig.reason, edgeBps: sig.edgeBps,
        sl: sig.stopLoss, tp: sig.takeProfit,
        risk: blocked ?? "PASS",
        wouldTrade: sig.side !== "NONE" && blocked === null && !PAPER ? "LIVE (not in paper mode)" : "NO",
      };
      (out.pools as unknown[]).push(row);
      console.log(`[${now}] ${j.name} spot=${q.spotPrice} twap5m=${q.twapPrice} fair=${fv} -> ${sig.side} (${sig.reason}) risk=${row.risk}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      (out.pools as unknown[]).push({ pair: j.name, error: msg });
      console.log(`[${now}] ${j.name} ERROR: ${msg}`);
    }
  }
  fs.writeFileSync(STATE_PATH, JSON.stringify(out, null, 2));
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(history, null, 2));
  console.log(`state written to ${STATE_PATH}`);
}

async function main(): Promise<void> {
  if (!PAPER) {
    console.log("Refusing to run in live mode: v0.1.0 is paper-only. Use --paper.");
    process.exit(2);
  }
  if (ONCE) { await oneCycle(); return; }
  for (;;) { await oneCycle(); await new Promise((r) => setTimeout(r, 30000)); }
}

main().catch((e) => { console.error(e); process.exit(1); });
void FEE_TIER;
