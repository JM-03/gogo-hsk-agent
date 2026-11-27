// HSK Chain + HSKSwap addresses — VERIFIED ON-CHAIN 27 Nov 2026 (testnet, chain 133)
// via eth_getCode + factory.getPool() against https://testnet.hsk.xyz.
// Mainnet addresses (chain 177) from two independent sources (Sentinel npm extract + Avow).
export const CHAINS = {
  testnet: {
    chainId: 133,
    rpc: process.env.HSK_TESTNET_RPC || "https://testnet.hsk.xyz",
    explorer: "https://testnet-explorer.hskchain.net",
    factory: "0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0",
    router: "0xa6914E66690c6794244B5f66a09eAEbf66254237",
    quoter: "0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC",
    npm: "0x73dEc6bfa6751509b08480bd97f54b874E3b20e8",
    tokens: {
      tUSDT: { address: "0xD57a8171b83E154145f47DcE512786173a9A36ca", decimals: 6, faucetAmount: "1000" },
      tWBTC: { address: "0x2C7A171A58AE1690Cf1e01e296aB0CF9Dfc04aA2", decimals: 8, faucetAmount: "0.01" },
      tWHSK: { address: "0x198c3EC5530463290e2F16988Bf6B8006F4C6995", decimals: 18, faucetAmount: "10000" },
    },
    pools: {
      // fee tier 3000 = 0.30% per leg, 0.60% round-trip
      "tWBTC/tUSDT": "0x9d6A06ae873aD5d34ef13Ac8afE3BA80d1A5eF07",
      "tWHSK/tUSDT": "0x840fa6e439F52cEa60dABec8BBB820DE80dDb542",
    },
  },
  mainnet: {
    chainId: 177,
    rpc: process.env.HSK_MAINNET_RPC || "https://mainnet.hsk.xyz",
    explorer: "https://hsk.blockscout.com",
    factory: "0x972cA9D1662F5e029cD18327D29026532E84c742",
    router: "0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3",
    quoter: "0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD",
    tokens: {
      USDT: { address: "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029", decimals: 6 },
      WETH: { address: "0xefd4bC9afD210517803f293ABABd701CaeeCdfd0", decimals: 18 },
      WBTC: { address: "0x6119CA49a79f5825C8B345F8d7aC36B272565b14", decimals: 8 },
      WHSK: { address: "0xB210D2120d57b758EE163cFfb43e73728c471Cf1", decimals: 18 },
    },
    pools: {
      "USDT/WETH": "0xb92b79ed6b370D5cFee2E14B1D0983C258304C16",
      "USDT/WBTC": "0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A",
      "USDT/WHSK": "0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC",
    },
  },
} as const;

export type ChainName = keyof typeof CHAINS;

// Live on-chain facts measured 27 Nov 2026 (testnet block ~0x229b67e, re-checked 14:05 WIB):
// - getPool(tUSDT,tWHSK,3000) == 0x840fa6...Db542  ✓
// - getPool(tUSDT,tWBTC,3000) == 0x9d6A06...eF07   ✓
// - TestToken.faucet() is PUBLIC, once/hour/address (tUSDT 1000, tWBTC 0.01, tWHSK 10000).
// - Paper run 27 Nov 14:05 WIB: tWHSK spot $0.0869 (sane vs real HSK ~$0.08),
//   tWBTC spot $77,255 vs CEX ~$61,692 — pool price is STALE (trades are rare,
//   price lags the market by a lot). TWAP works, cardinality 64 on both pools.
//   So: never trade on testnet spot alone; TWAP + CEX confirmation required,
//   and expect big stale gaps — the agent must reject most of them.
export const FEE_TIER = 3000;
export const POOL_FEE_BPS = 30; // per leg
export const ROUND_TRIP_FEE_BPS = 60;
export const GAS_PER_TRADE_USD = 0.04; // mainnet, measured by Avow @ 500 gwei
