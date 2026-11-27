import { ethers } from "ethers";

// Minimal Uniswap V3 ABIs — no @hskswap/* package (unverified in npm registry).
const POOL_ABI = [
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function liquidity() view returns (uint128)",
];
const QUOTER_ABI = [
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
];
const ROUTER_ABI = [
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountMinOut, uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)",
];
const ERC20_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function faucet()",
];

export interface PoolQuote {
  pool: string;
  sqrtPriceX96: bigint;
  tick: number;
  observationCardinality: number;
  spotPrice: number; // token1 per token0, human units (needs decimals)
  twapPrice: number | null; // 5-min TWAP, same units; null when cardinality <= 1
}

export function priceFromSqrt(sqrtPriceX96: bigint, dec0: number, dec1: number): number {
  // price token1/token0 (raw) = (sqrtPriceX96 / 2^96)^2, then adjust decimals
  const q96 = 2n ** 96n;
  const num = sqrtPriceX96 * sqrtPriceX96;
  const den = q96 * q96;
  // use float — enough for a quote display; execution uses the on-chain quote
  const raw = Number(num) / Number(den);
  return raw * 10 ** (dec0 - dec1);
}

export class HskSwap {
  provider: ethers.JsonRpcProvider;
  quoter: ethers.Contract;
  router: ethers.Contract;

  constructor(rpcUrl: string, quoterAddr: string, routerAddr: string) {
    this.provider = new ethers.JsonRpcProvider(rpcUrl);
    this.quoter = new ethers.Contract(quoterAddr, QUOTER_ABI, this.provider);
    this.router = new ethers.Contract(routerAddr, ROUTER_ABI, this.provider);
  }

  pool(address: string): ethers.Contract {
    return new ethers.Contract(address, POOL_ABI, this.provider);
  }

  async readPool(poolAddr: string, dec0: number, dec1: number): Promise<PoolQuote> {
    const p = this.pool(poolAddr);
    const [slot0, token0, token1, fee] = await Promise.all([
      p.slot0(), p.token0(), p.token1(), p.fee(),
    ]);
    void token0; void token1; void fee;
    const spotPrice = priceFromSqrt(slot0.sqrtPriceX96, dec0, dec1);
    let twapPrice: number | null = null;
    if (slot0.observationCardinality > 1) {
      try {
        const [cumul] = await p.observe([300, 0]);
        const tickAvg = Number(cumul[1] - cumul[0]) / 300;
        twapPrice = Math.pow(1.0001, tickAvg) * 10 ** (dec0 - dec1);
      } catch {
        twapPrice = null; // e.g. WBTC mainnet pool: cardinality 1, TWAP unreadable
      }
    }
    return {
      pool: poolAddr,
      sqrtPriceX96: slot0.sqrtPriceX96,
      tick: Number(slot0.tick),
      observationCardinality: Number(slot0.observationCardinality),
      spotPrice,
      twapPrice,
    };
  }

  /** On-chain quote (staticCall — QuoterV2 is not view). */
  async quote(tokenIn: string, tokenOut: string, amountIn: bigint, fee = 3000): Promise<bigint> {
    const [amountOut] = await this.quoter.quoteExactInputSingle.staticCall({
      tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n,
    });
    return amountOut;
  }

  /** Execute a swap. Caller must have approved the router first. Returns tx hash. */
  async swap(
    signer: ethers.Signer,
    tokenIn: string, tokenOut: string, amountIn: bigint,
    slippageBps: number, fee = 3000,
  ): Promise<string> {
    const quoted = await this.quote(tokenIn, tokenOut, amountIn, fee);
    const amountMinOut = (quoted * BigInt(10000 - slippageBps)) / 10000n;
    const router = this.router.connect(signer) as ethers.Contract;
    const tx = await router.exactInputSingle({
      tokenIn, tokenOut, fee,
      recipient: await signer.getAddress(),
      amountIn, amountMinOut, sqrtPriceLimitX96: 0n,
    });
    const receipt = await tx.wait();
    return receipt?.hash ?? tx.hash;
  }

  async approve(signer: ethers.Signer, tokenAddr: string, spender: string, amount: bigint): Promise<string> {
    const token = new ethers.Contract(tokenAddr, ERC20_ABI, signer);
    const tx = await token.approve(spender, amount);
    const receipt = await tx.wait();
    return receipt?.hash ?? tx.hash;
  }
}
