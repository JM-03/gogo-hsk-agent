// Deploy TradeJournal.sol to HSK testnet (133) — or mainnet (177) with --mainnet.
// Compile first:  npx solc --bin --abi --optimize contracts/TradeJournal.sol -o build/
// Run:             node dist/scripts/deploy-journal.js            (testnet)
//                  node dist/scripts/deploy-journal.js --mainnet  (mainnet — needs real HSK in .env)
// Writes the deployed address to journal-address-<network>.json (gitignored).
import { ethers } from "ethers";
import * as fs from "fs";
import * as path from "path";

function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  const p = path.join(__dirname, "..", "..", ".env");
  if (!fs.existsSync(p)) throw new Error(".env not found");
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

async function main() {
  const mainnet = process.argv.includes("--mainnet");
  const env = loadEnv();
  const rpc = mainnet ? (env.HSK_MAINNET_RPC || "https://mainnet.hsk.xyz") : (env.HSK_TESTNET_RPC || "https://testnet.hsk.xyz");
  const key = mainnet ? env.MAINNET_PRIVATE_KEY : env.AGENT_PRIVATE_KEY;
  if (!key) throw new Error(mainnet ? "MAINNET_PRIVATE_KEY missing in .env" : "AGENT_PRIVATE_KEY missing in .env");
  const provider = new ethers.JsonRpcProvider(rpc);
  const wallet = new ethers.Wallet(key, provider);
  console.log("network:", mainnet ? "mainnet-177" : "testnet-133", "deployer:", wallet.address);
  console.log("balance:", ethers.formatEther(await provider.getBalance(wallet.address)));

  const bin = fs.readFileSync(path.join(__dirname, "..", "..", "build", "contracts_TradeJournal_sol_TradeJournal.bin"), "utf8").trim();
  const abi = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "build", "contracts_TradeJournal_sol_TradeJournal.abi"), "utf8"));
  const factory = new ethers.ContractFactory(abi, bin, wallet);
  // maxTrade $25, daily loss $50, max exposure $150 (6-decimal USDT units)
  const c = await factory.deploy(wallet.address, 25_000000n, 50_000000n, 150_000000n);
  console.log("deploy tx:", c.deploymentTransaction()?.hash);
  const addr = await c.getAddress();
  console.log("TradeJournal deployed:", addr);
  const out = { network: mainnet ? "mainnet-177" : "testnet-133", address: addr, deployer: wallet.address, tx: c.deploymentTransaction()?.hash };
  fs.writeFileSync(path.join(__dirname, "..", "..", `journal-address-${mainnet ? "mainnet" : "testnet"}.json`), JSON.stringify(out, null, 2));
  console.log("wrote journal-address-" + (mainnet ? "mainnet" : "testnet") + ".json");
}
main().catch((e) => { console.error(e); process.exit(1); });
