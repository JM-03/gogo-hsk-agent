// Fair-value feed — public CEX / aggregator prices, no key needed.
// Used ONLY as the spread-revert reference (pool vs fair value). Never as the
// execution price: execution always quotes on-chain via QuoterV2 first.

export async function coingeckoPrice(coinId: "bitcoin" | "hashkey-platform-token" | "ethereum"): Promise<number | null> {
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=usd`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as Record<string, { usd: number }>;
    return j[coinId]?.usd ?? null;
  } catch {
    return null;
  }
}

export async function gatePrice(pair: string): Promise<number | null> {
  // Gate.io public ticker, e.g. BTC_USDT, HSK_USDT
  try {
    const res = await fetch(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${pair}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as Array<{ last: string }>;
    const v = Number(j?.[0]?.last);
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** Best-effort fair value for a base asset, trying CoinGecko then Gate.io.
 * NOTE: CoinGecko's `hashkey-platform-token` id returns 200 + `{}` (no price),
 * so HSK goes straight to Gate.io — the CoinGecko call for HSK is dead. */
export async function fairValue(base: "BTC" | "HSK" | "ETH"): Promise<number | null> {
  if (base === "HSK") return gatePrice("HSK_USDT");
  const cg = base === "BTC" ? "bitcoin" : "ethereum";
  return (await coingeckoPrice(cg as never)) ?? (await gatePrice(`${base}_USDT`));
}
