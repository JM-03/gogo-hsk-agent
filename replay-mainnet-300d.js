// Quantitative replay v3: HSK mainnet (177) HSKSwap pools, 300 days (Feb–Nov 2026),
// ON-CHAIN ONLY. Same method as the 30-day replay (v2): swap count + USDT
// volume per pool, executed-price dispersion, median |jump| between swaps,
// plus paper-log gap stats. Extends the 30-day window to match the longest
// rival replay (~40k swaps) — same evidence, longer window, no new claims.
// v1 tried CoinGecko market_chart/range for CEX fair values: the endpoint
// 401s now (key required) and the HSK coin id 404s, so v1's gap numbers are
// UNRELIABLE and are discarded. v2 measures staleness without any CEX feed:
//  - swap count + USDT volume per pool (thin = stale)
//  - executed-price dispersion: min/median/max + median |jump| between
//    consecutive swaps (a pool that trades rarely leaves its price wherever
//    the last trade put it — exactly the spread the agent harvests)
// Plus: paper-log gap stats (pool spot vs live CEX fair, logged every 30s
// by the running paper loop — both sources already verified live).
const { ethers } = require("ethers");
const fs = require("fs");

const RPC = "https://mainnet.hsk.xyz";
const POOLS = [
  { name: "USDT/WETH", addr: "0xb92b79ed6b370D5cFee2E14B1D0983C258304C16" },
  { name: "USDT/WBTC", addr: "0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A" },
  { name: "USDT/WHSK", addr: "0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC" },
];
const DAYS = 300;
const SWAP_TOPIC = ethers.id("Swap(address,address,int256,int256,uint160,uint128,int24)");
const POOL_ABI = ["function token0() view returns (address)", "function token1() view returns (address)"];
const DEC = { "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029": 6, "0xefd4bC9afD210517803f293ABABd701CaeeCdfd0": 18, "0x6119CA49a79f5825C8B345F8d7aC36B272565b14": 8, "0xB210D2120d57b758EE163cFfb43e73728c471Cf1": 18 };
const USDT = "0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029"; // lowercase of 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029 (tail is BfFf, not BfBf)

async function getLogsWithRetry(provider, filter, label) {
  // mainnet.hsk.xyz drops connections under long sequential scans
  // (300d run aborted at chunk ~900 with "aborted"); retry with backoff.
  let delayMs = 2000;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      return await provider.getLogs(filter);
    } catch (e) {
      if (attempt === 6) throw e;
      console.log(label, `getLogs failed (attempt ${attempt}/6): ${e.message} — retrying in ${delayMs}ms`);
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs = Math.min(delayMs * 2, 30000);
    }
  }
}

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC);
  const head = await provider.getBlockNumber();
  const fromBlock = head - Math.floor((DAYS * 86400) / 2);
  console.log(`head=${head} fromBlock~${fromBlock} window=${DAYS}d`);
  const out = { window_days: DAYS, generated_utc: new Date().toISOString(), method: "on-chain Swap events only; no CEX feed (CoinGecko range endpoint 401s, HSK id 404s)", pools: {} };

  for (const pool of POOLS) {
    const c = new ethers.Contract(pool.addr, POOL_ABI, provider);
    const [t0, t1] = [await c.token0(), await c.token1()];
    const d0 = DEC[t0], d1 = DEC[t1];
    const usdtIsT1 = t1.toLowerCase() === USDT;
    let swaps = [];
    const CHUNK = 5000;
    let chunk = 0;
    for (let a = fromBlock; a <= head; a += CHUNK) {
      const b = Math.min(a + CHUNK - 1, head);
      const logs = await getLogsWithRetry(provider, { address: pool.addr, topics: [SWAP_TOPIC], fromBlock: a, toBlock: b }, `${pool.name} chunk ${chunk + 1}`);
      if (++chunk % 100 === 0) console.log(pool.name, "chunk", chunk, "block", b, "swaps so far", swaps.length);
      for (const log of logs) {
        const dec = ethers.AbiCoder.defaultAbiCoder().decode(["int256", "int256", "uint160", "uint128", "int24"], log.data);
        const sqrt = Number(dec[2]) / 2 ** 96;
        let price = sqrt * sqrt * 10 ** (d0 - d1);
        if (!usdtIsT1) price = 1 / price;
        const usdtVol = Math.abs(Number(usdtIsT1 ? dec[1] : dec[0])) / 1e6;
        // getLogs returns logs in block order; no per-swap getBlock needed
        // (v2 needs no timestamps — no CEX comparison).
        swaps.push({ price, usdtVol });
      }
    }
    // logs arrive in block order across sequential chunks; no re-sort needed.
    const prices = swaps.map((s) => s.price).sort((a, b) => a - b);
    const n = swaps.length;
    const med = n ? prices[Math.floor(n / 2)] : null;
    const jumps = [];
    for (let i = 1; i < swaps.length; i++) {
      if (swaps[i - 1].price > 0) jumps.push(Math.abs(swaps[i].price / swaps[i - 1].price - 1) * 10000);
    }
    jumps.sort((a, b) => a - b);
    const medJump = jumps.length ? jumps[Math.floor(jumps.length / 2)] : null;
    const vol = swaps.reduce((s, x) => s + x.usdtVol, 0);
    out.pools[pool.name] = {
      swaps: n,
      total_usdt_volume: Math.round(vol * 100) / 100,
      executed_price_min: n ? +prices[0].toFixed(4) : null,
      executed_price_median: med === null ? null : +med.toFixed(4),
      executed_price_max: n ? +prices[n - 1].toFixed(4) : null,
      price_range_vs_median_bps: n && med ? Math.round(((prices[n - 1] - prices[0]) / med) * 10000) : null,
      median_jump_between_swaps_bps: medJump === null ? null : Math.round(medJump),
    };
    console.log(pool.name, JSON.stringify(out.pools[pool.name]));
  }

  // Paper-log gap stats: "pool NNN bps above fair value" lines (live CEX fair).
  const logPath = __dirname + "/../agent/paper.log";
  let gaps = [];
  if (fs.existsSync(logPath)) {
    for (const line of fs.readFileSync(logPath, "utf8").split("\n")) {
      const m = line.match(/pool (\d+) bps above fair/);
      if (m) gaps.push(parseInt(m[1], 10));
    }
  }
  gaps.sort((a, b) => a - b);
  out.paper_log_gap_bps = gaps.length
    ? { samples: gaps.length, min: gaps[0], median: gaps[Math.floor(gaps.length / 2)], max: gaps[gaps.length - 1], note: "pool spot vs live CEX fair, from the running paper loop log (current run only)" }
    : { samples: 0 };
  console.log("paper gaps:", JSON.stringify(out.paper_log_gap_bps));
  fs.writeFileSync(__dirname + "/replay-mainnet-300d.json", JSON.stringify(out, null, 2));
  console.log("wrote replay-mainnet-300d.json");
}
main().catch((e) => { console.error("REPLAY FAILED:", e.message); process.exit(1); });
