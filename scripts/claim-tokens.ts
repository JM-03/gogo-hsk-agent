// Claim TestToken faucet() x3 on HSK testnet (133) with the agent wallet.
// Run AFTER the wallet has tHSK gas from faucet.hsk.xyz:
//   npx tsx scripts/claim-tokens.ts   (or: node dist/scripts/claim-tokens.js)
// Testnet only — the wallet is throwaway, its key lives in .env (gitignored).
import { ethers } from "ethers";
import * as fs from "fs";
import * as path from "path";

const TOKENS: Record<string, string> = {
  tUSDT: "0xD57a8171b83E154145f47DcE512786173a9A36ca",
  tWBTC: "0x2C7A171A58AE1690Cf1e01e296aB0CF9Dfc04aA2",
  tWHSK: "0x198c3EC5530463290e2F16988Bf6B8006F4C6995",
};
const ABI = ["function faucet() external", "function balanceOf(address) external view returns (uint256)", "function decimals() external view returns (uint8)", "function symbol() external view returns (string)"];

function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  const p = path.join(__dirname, "..", "..", ".env");
  if (!fs.existsSync(p)) throw new Error(".env not found — generate the agent wallet first");
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

async function main() {
  const env = loadEnv();
  const provider = new ethers.JsonRpcProvider(env.HSK_TESTNET_RPC || "https://testnet.hsk.xyz");
  const wallet = new ethers.Wallet(env.AGENT_PRIVATE_KEY!, provider);
  console.log("wallet:", wallet.address);
  console.log("tHSK balance:", ethers.formatEther(await provider.getBalance(wallet.address)));
  for (const [name, addr] of Object.entries(TOKENS)) {
    const c = new ethers.Contract(addr, ABI, wallet);
    const before = await c.balanceOf(wallet.address);
    console.log(`${name} before:`, ethers.formatUnits(before, await c.decimals()), await c.symbol());
    try {
      const tx = await c.faucet();
      console.log(`${name} faucet tx:`, tx.hash);
      await tx.wait();
      const after = await c.balanceOf(wallet.address);
      console.log(`${name} after:`, ethers.formatUnits(after, await c.decimals()));
    } catch (e: any) {
      console.log(`${name} faucet() FAILED:`, e?.shortMessage || e?.message || e);
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
