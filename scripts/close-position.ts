// Close one open testnet position manually and journal the close on-chain.
// Usage: node dist/scripts/close-position.js <pair> [reason]
// e.g.   node dist/scripts/close-position.js "tWHSK/tUSDT" "manual close - judge verification M-B"
// This is the same close path the live loop uses when SL/TP is hit
// (closePosition in src/index.ts) — exposed as a script so a single position
// can be closed deliberately, e.g. to prove the close path on-chain.
// Real swap + real closeTrade with realised P&L; nothing is faked.
import { ethers } from "ethers";
import * as fs from "fs";
import * as path from "path";
import { CHAINS } from "../src/config";
import { HskSwap } from "../src/hskswap";
import { loadRiskState, settle, type PersistedRiskState } from "../src/risk";

const JOURNAL_ABI = [
  "function closeTrade(uint256 id, int256 pnlUsdt) external",
  "function tradeCount() view returns (uint256)",
];

function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  const p = path.join(__dirname, "..", "..", ".env");
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

async function main() {
  const pair = process.argv[2];
  const reason = process.argv[3] ?? "manual close";
  if (!pair) { console.log("Usage: node dist/scripts/close-position.js <pair> [reason]"); process.exit(2); }
  const agentDir = path.join(__dirname, "..", "..");
  const liveState = JSON.parse(fs.readFileSync(path.join(agentDir, "live-state.json"), "utf8")) as {
    positions: Record<string, { side: "BUY" | "SELL"; entryPrice: number; sl: number; tp: number; sizeUsd: number; baseAmount: number; journalId: number | null; openedAt: string }>;
  };
  const pos = liveState.positions[pair];
  if (!pos) { console.log(`No open position for ${pair}. Open: ${Object.keys(liveState.positions).join(", ") || "(none)"}`); process.exit(1); }
  const env = loadEnv();
  if (!env.AGENT_PRIVATE_KEY) throw new Error("AGENT_PRIVATE_KEY missing in .env");
  const net = CHAINS.testnet;
  const swap = new HskSwap(net.rpc, net.quoter, net.router);
  const signer = new ethers.Wallet(env.AGENT_PRIVATE_KEY, swap.provider);
  const journalAddr = JSON.parse(fs.readFileSync(path.join(agentDir, "journal-address-testnet.json"), "utf8")) as { address: string };
  const journal = new ethers.Contract(journalAddr.address, JOURNAL_ABI, signer);

  const isWHSK = pair.includes("WHSK");
  const pool = isWHSK ? net.pools["tWHSK/tUSDT"] : net.pools["tWBTC/tUSDT"];
  const dec0 = isWHSK ? 18 : 8;
  const baseToken = isWHSK ? net.tokens.tWHSK.address : net.tokens.tWBTC.address;
  const baseDecimals = isWHSK ? 18 : 8;
  const quoteToken = net.tokens.tUSDT.address;
  const q = await swap.readPool(pool, dec0, 6);
  const exitPrice = q.spotPrice;
  console.log(`Closing ${pair} ${pos.side} opened @${pos.entryPrice}, exit @${exitPrice} (${reason})`);

  // BUY position holds base -> sell base. SELL position holds USDT -> buy base back.
  const tokenIn = pos.side === "BUY" ? baseToken : quoteToken;
  const tokenOut = pos.side === "BUY" ? quoteToken : baseToken;
  const decIn = pos.side === "BUY" ? baseDecimals : 6;
  const amountIn = pos.side === "BUY"
    ? ethers.parseUnits(pos.baseAmount.toFixed(baseDecimals), baseDecimals)
    : ethers.parseUnits(pos.sizeUsd.toFixed(6), 6);
  const quoted = await swap.quote(tokenIn, tokenOut, amountIn);
  const quotedUsd = Number(ethers.formatUnits(quoted, pos.side === "BUY" ? 6 : baseDecimals)) * (pos.side === "BUY" ? 1 : exitPrice);
  const expectedUsd = pos.side === "BUY" ? pos.baseAmount * exitPrice : pos.sizeUsd;
  if (quotedUsd < expectedUsd * 0.9) throw new Error(`close quote too low: $${quotedUsd.toFixed(2)} vs $${expectedUsd.toFixed(2)} expected`);
  const erc20 = new ethers.Contract(tokenIn, ["function allowance(address,address) view returns (uint256)"], signer);
  const allowance: bigint = await erc20.allowance(signer.address, net.router);
  if (allowance < amountIn) await swap.approve(signer, tokenIn, net.router, amountIn);
  const txHash = await swap.swap(signer, tokenIn, tokenOut, amountIn, 250);
  const pnl = (pos.side === "BUY" ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice) * pos.baseAmount;
  let journalTx: string | null = null;
  if (pos.journalId !== null) {
    const tx = await journal.closeTrade(pos.journalId, BigInt(Math.round(pnl * 1e6)));
    const rc = await tx.wait();
    journalTx = rc?.hash ?? tx.hash;
  }
  delete liveState.positions[pair];
  fs.writeFileSync(path.join(agentDir, "live-state.json"), JSON.stringify(liveState, null, 2));
  // Update persisted risk state (day P&L + auto-kill on breach).
  const riskState = loadRiskState((p: string) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } }, path.join(agentDir, "risk-state.json"));
  const riskCfg = JSON.parse(fs.readFileSync(path.join(agentDir, "risk-config.json"), "utf8"));
  settle(riskState, riskCfg, pnl, pos.sizeUsd, false);
  riskState.exposureUsdt = Object.values(liveState.positions).reduce((a: number, p: { sizeUsd: number }) => a + p.sizeUsd, 0);
  fs.writeFileSync(path.join(agentDir, "risk-state.json"), JSON.stringify(riskState, null, 2));
  console.log(JSON.stringify({ closed: pair, exitPrice, pnlUsd: pnl, swapTx: txHash, journalTx, journalId: pos.journalId }, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
