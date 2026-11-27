import * as fs from "fs";
import * as path from "path";
import { ethers } from "ethers";
import { CHAINS, FEE_TIER } from "./config";
import { HskSwap } from "./hskswap";
import { decide } from "./strategy";
import { checkTrade, DEFAULT_RISK, freshState } from "./risk";
import { fairValue } from "./price";

// Modes:
//   --paper            poll + decide only, NEVER trade (v0.1.0 behaviour)
//   --live --once      execute ONE trade per pair max, testnet only (v0.2.0)
//   --live (no --once) same, looping every 30s, 30-min cooldown per pair
// Usage: npm run paper | npm run paper:watch | npm run live:once
// State is written to state.json for the chat UI (src/server.ts).
// Live trades are recorded in live-state.json (cooldown + tx hashes).
const STATE_PATH = path.join(__dirname, "..", "state.json");
const HISTORY_PATH = path.join(__dirname, "..", "history.json");
const LIVE_STATE_PATH = path.join(__dirname, "..", "live-state.json");
const JOURNAL_PATH = path.join(__dirname, "..", "journal-address-testnet.json");
const JOURNAL_ABI = [
  "function logTrade(address pool, bool buy, uint256 sizeUsdt, uint256 price) external returns (uint256 id)",
  "function killed() view returns (bool)",
  "function tradeCount() view returns (uint256)",
];
const TRADE_COOLDOWN_MS = 30 * 60 * 1000; // 30 min per pair between live trades

function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  const p = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function loadHistory(): Record<string, number[]> {
  try { return JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8")) as Record<string, number[]>; }
  catch { return {}; }
}
const args = new Set(process.argv.slice(2));
const PAPER = args.has("--paper");
const LIVE = args.has("--live");
const ONCE = args.has("--once");

interface LiveState { lastTradeAt: Record<string, number>; trades: unknown[]; }
function loadLiveState(): LiveState {
  try { return JSON.parse(fs.readFileSync(LIVE_STATE_PATH, "utf8")) as LiveState; }
  catch { return { lastTradeAt: {}, trades: [] }; }
}

async function maybeTradeLive(opts: {
  swap: HskSwap; signer: ethers.Wallet; journal: ethers.Contract | null;
  pair: string; pool: string; signal: "BUY" | "SELL";
  spot: number; baseToken: string; baseDecimals: number; quoteToken: string; quoteDecimals: number;
  liveState: LiveState;
}): Promise<Record<string, unknown> | null> {
  const now = Date.now();
  const last = opts.liveState.lastTradeAt[opts.pair] ?? 0;
  if (now - last < TRADE_COOLDOWN_MS) {
    return { executed: false, reason: `cooldown: last trade ${Math.round((now - last) / 60000)} min ago` };
  }
  // Size: $25 max (risk cap), limited by wallet balance of the token we sell.
  const tokenIn = opts.signal === "BUY" ? opts.quoteToken : opts.baseToken;
  const tokenOut = opts.signal === "BUY" ? opts.baseToken : opts.quoteToken;
  const decIn = opts.signal === "BUY" ? opts.quoteDecimals : opts.baseDecimals;
  const erc20 = new ethers.Contract(tokenIn, ["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)"], opts.signer);
  const balance: bigint = await erc20.balanceOf(opts.signer.address);
  const usdPerBase = opts.spot; // USDT per 1 base token
  const amountInUsd = opts.signal === "BUY" ? 25 : Math.min(25, Number(ethers.formatUnits(balance, decIn)) * usdPerBase);
  if (amountInUsd <= 0.5) return { executed: false, reason: `balance too small for a trade ($${amountInUsd.toFixed(2)})` };
  const amountIn = ethers.parseUnits((opts.signal === "BUY" ? amountInUsd : amountInUsd / usdPerBase).toFixed(decIn), decIn);
  if (amountIn > balance) return { executed: false, reason: "insufficient balance" };
  const quoted = await opts.swap.quote(tokenIn, tokenOut, amountIn);
  const quotedUsd = Number(ethers.formatUnits(quoted, opts.signal === "BUY" ? opts.baseDecimals : opts.quoteDecimals)) * (opts.signal === "BUY" ? usdPerBase : 1);
  if (quotedUsd < amountInUsd * 0.9) return { executed: false, reason: `quote too low: $${quotedUsd.toFixed(2)} out for $${amountInUsd.toFixed(2)} in (slippage guard)` };
  const allowance: bigint = await erc20.allowance(opts.signer.address, CHAINS.testnet.router);
  let approveTx: string | null = null;
  if (allowance < amountIn) {
    approveTx = await opts.swap.approve(opts.signer, tokenIn, CHAINS.testnet.router, amountIn);
  }
  const txHash = await opts.swap.swap(opts.signer, tokenIn, tokenOut, amountIn, 250);
  const sizeUsdt = BigInt(Math.round(amountInUsd * 1e6));
  const price18 = BigInt(Math.round(opts.spot * 1e18));
  let journalTx: string | null = null; let journalId: string | null = null;
  if (opts.journal) {
    try {
      const tx = await opts.journal.logTrade(opts.pool, opts.signal === "BUY", sizeUsdt, price18);
      const rc = await tx.wait();
      journalTx = rc?.hash ?? tx.hash;
      journalId = "logged";
    } catch (e) {
      journalTx = `FAILED: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const rec = { pair: opts.pair, side: opts.signal, sizeUsd: amountInUsd, spot: opts.spot, txHash, approveTx, journalTx, journalId, at: new Date().toISOString() };
  opts.liveState.lastTradeAt[opts.pair] = now;
  opts.liveState.trades.push(rec);
  fs.writeFileSync(LIVE_STATE_PATH, JSON.stringify(opts.liveState, null, 2));
  return { executed: true, ...rec };
}

async function oneCycle(): Promise<void> {
  const net = CHAINS.testnet;
  const swap = new HskSwap(net.rpc, net.quoter, net.router);
  const history = loadHistory();
  const state = freshState();
  const now = new Date().toISOString();
  const out: Record<string, unknown> = { time: now, network: "hsk-testnet-133", paper: PAPER, live: LIVE, pools: [] as unknown[], trades: [] as unknown[] };

  let signer: ethers.Wallet | null = null;
  let journal: ethers.Contract | null = null;
  const liveState = loadLiveState();
  if (LIVE) {
    const env = loadEnv();
    if (!env.AGENT_PRIVATE_KEY) throw new Error("LIVE needs AGENT_PRIVATE_KEY in .env");
    signer = new ethers.Wallet(env.AGENT_PRIVATE_KEY, swap.provider);
    console.log(`LIVE (testnet only) as ${signer.address}`);
    if (fs.existsSync(JOURNAL_PATH)) {
      const j = JSON.parse(fs.readFileSync(JOURNAL_PATH, "utf8")) as { address: string };
      journal = new ethers.Contract(j.address, JOURNAL_ABI, signer);
      console.log(`TradeJournal: ${j.address} (killed=${await journal.killed()}, trades=${await journal.tradeCount()})`);
    } else {
      console.log("No TradeJournal deployed yet — trades will NOT be journaled on-chain");
    }
  }

  // tWBTC/tUSDT is the sane testnet pool; tWHSK/tUSDT spot is sane too ($0.087
  // vs real ~$0.08) but both pools go stale between trades — TWAP + CEX
  // confirmation is mandatory, most gaps are rejected.
  const jobs = [
    { name: "tWBTC/tUSDT", pool: net.pools["tWBTC/tUSDT"], dec0: 8, dec1: 6, base: "BTC" as const, baseToken: net.tokens.tWBTC.address, baseDecimals: 8 },
    { name: "tWHSK/tUSDT", pool: net.pools["tWHSK/tUSDT"], dec0: 18, dec1: 6, base: "HSK" as const, baseToken: net.tokens.tWHSK.address, baseDecimals: 18 },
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
      let trade: Record<string, unknown> | null = null;
      if (LIVE && signer && sig.side !== "NONE" && blocked === null) {
        trade = await maybeTradeLive({
          swap, signer, journal, pair: j.name, pool: j.pool, signal: sig.side,
          spot: q.spotPrice, baseToken: j.baseToken, baseDecimals: j.baseDecimals,
          quoteToken: net.tokens.tUSDT.address, quoteDecimals: 6, liveState,
        });
        (out.trades as unknown[]).push(trade);
      }
      const row = {
        pair: j.name, pool: j.pool, spot: q.spotPrice, twap5m: q.twapPrice,
        cardinality: q.observationCardinality, fairValue: fv,
        signal: sig.side, reason: sig.reason, edgeBps: sig.edgeBps,
        sl: sig.stopLoss, tp: sig.takeProfit,
        risk: blocked ?? "PASS",
        wouldTrade: sig.side !== "NONE" && blocked === null && !PAPER ? "LIVE (not in paper mode)" : "NO",
        trade,
      };
      (out.pools as unknown[]).push(row);
      console.log(`[${now}] ${j.name} spot=${q.spotPrice} twap5m=${q.twapPrice} fair=${fv} -> ${sig.side} (${sig.reason}) risk=${row.risk}${trade ? ` TRADE=${JSON.stringify(trade)}` : ""}`);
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
  if (!PAPER && !LIVE) {
    console.log("Usage: npm run paper | npm run paper:watch | npm run live:once");
    process.exit(2);
  }
  if (LIVE) console.log("LIVE mode: testnet 133 ONLY, max $25/trade, 30-min cooldown per pair.");
  if (ONCE) { await oneCycle(); return; }
  for (;;) { await oneCycle(); await new Promise((r) => setTimeout(r, 30000)); }
}

main().catch((e) => { console.error(e); process.exit(1); });
void FEE_TIER;
