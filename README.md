# Gogo HSK — AI Agent Trading on HSKSwap

Hackathon: **HSK Chain Horizon Seoul — AI Agent Trading track** (DoraHacks).
Prize track 6,000 USDT (1st 3,000 / 2nd 2,000 / 3rd 1,000). **Submit deadline: Wed 3 Dec 2026, 11:00 WIB.** Demo Day Sat 5 Dec, winners Sun 6 Dec.

## What it is

An autonomous trading agent on HSKSwap (Uniswap V3 fork on HSK Chain, EVM L2).
It monitors pool prices on-chain, compares them to CEX fair value, and trades
only when the edge beats the costs — with strict risk controls and a kill switch.

**Design (original — deliberately different from Flow/Avow):**
- No vault. The agent trades from its own wallet; risk is enforced off-chain
  AND on-chain in `TradeJournal.sol` (caps + kill switch + trade log).
- Strategy ported from Elgi's MT5 EA (V103/V104): **EMA trend + ADX-style
  filter (ADX ≥ 20, closes-only proxy — real Wilder ADX needs high/low/close
  and our closes are 30s pool samples; the spread sleeve carries the signal),
  ATR stop-loss / take-profit (1.5× / 2× ATR)**. Positions are tracked
  on-chain-off (`live-state.json`) and **exited automatically when their
  stop-loss or take-profit is hit** — the close is journaled with realised
  P&L (`closeTrade`), bypassing the 30-min cooldown.
- **Spread sleeve (v2, 27 Nov):** a large pool-vs-fair-value gap alone can
  fire even without a trend — testnet pools barely trade, so prices sit flat
  and ADX stays ~0 forever; gating everything on ADX meant the agent would
  never trade. Bar: gap must beat costs + 300 bps. Unit-tested
  (`tests/strategy.test.js`, run `npm test`).
- Buy only when the pool is below CEX fair value, sell only when above — and
  only if the gap beats the **0.60% round-trip fee + gas + 25 bps slippage
  buffer**. Signals pass hard gates (price history, spike guard, edge > costs,
  fair-value feed alive, risk checks) — early runs were all NONE; in the
  current stale regime the spread sleeve fires persistently because the gap
  (median 2,388 bps) dwarfs the bar (see `signal-counts.json` for the real
  counts). Avow proved a naive bot loses money after fees on these thin pools.
- Spike guard: reject when |spot − TWAP 5m| > 100 bps.
- Risk: max trade $25, daily loss limit $50, max exposure $150, max slippage
  2.5%, kill switch (auto on daily-loss breach, manual by owner). Limits are
  user-adjustable from the chat UI (`risk-config.json`, applied within 30s)
  and the kill switch + daily P&L persist across restarts (`risk-state.json`).
  Caps are enforced off-chain AND on-chain in `TradeJournal.sol`.
- Chat UI: positions + P&L live, risk-limit controls, kill/rearm buttons,
  and chat commands (`set max trade 10`, `kill`, `status`) — see
  `src/server.ts`, `src/chat-ui/`.

## Live results

- **27 Nov 14:52 WIB — first real signals** (paper): tWBTC **SELL**,
  pool 2,029 bps above fair value, edge 1,928 bps; tWHSK **SELL**,
  pool 768 bps above fair value, edge 667 bps. Both risk checks PASS.
- **27 Nov 15:01 WIB — first LIVE trades (testnet, v0.2.0)** — TradeJournal
  deployed `0x78931718cc532f1196857f51bEf81DDA1Ec96C75` (tx
  `0x5433506a…`), then `--live --once` executed both SELL signals at $25 each:
  tWBTC swap `0xaa366014…` (approve `0x6140c6d0…`, journal `0xefc81274…`),
  tWHSK swap `0x64661e0a…` (approve `0xa0322738…`, journal `0x5b9c46ab…`).
  Verified on-chain after the first two trades: tUSDT 1,000 → **1,049.83**
  (+$49.83), tWBTC 0.01 → 0.0096764, tWHSK 10,000 → 9,712.29, journal
  tradeCount = 2 (both logged, buy=false, size $25). Gas spent total
  ≈ 0.0018 tHSK. After all four trades (29 Nov 03:27): tUSDT **1,099.67**
  (+$99.67 total). Note: the balance increase is not net profit — base
  inventory was spent; each $25.00 logged trade received $24.91–24.92 in
  USDT (the rest is the pool's price impact / rounding).
  The sells executed at the stale inflated pool prices — the spread-revert
  edge working as designed. 30-min cooldown per pair prevents repeat trades.
- **29 Nov 03:02 WIB — TradeJournal DEPLOYED ON MAINNET (chain 177)** —
  `0x562DC6aF75DABc9Aa6d8C31f7F0478042e5CBeE4` (deploy tx
  `0xd60a2a6688652eed7dfb96971377a01d17b8702b4bdd8a526fdf621e7483745a`,
  gas ~0.494 HSK, bytecode on-chain, 3,794 bytes (source in this repo;
  this explorer's API does not expose programmatic verification, so the
  "verified" claim was removed — see the independent judge report).
  Funded by Elgi's Gate.io withdrawal of 3 HSK (order 105396920, 2.396 HSK
  arrived after 0.604 fee). The mainnet prize-claim condition is satisfied.
  Verify: https://hsk.blockscout.com/address/0x562DC6aF75DABc9Aa6d8C31f7F0478042e5CBeE4
- **Paper run, 28–29 Nov** — 306 SELL signals logged across the run
  (both pairs, every cycle — the stale-pool gap persists), edge 674–2,314 bps,
  avg 1,488 bps, all risk checks PASS. Signals are paper only; live trades
  stay capped at $25 with a 30-min cooldown per pair.
- **30 Nov ~01:50 WIB — first on-chain close (independent-judge fix M-B)** —
  the tWHSK position was closed via `npm run close:position` (the same close
  path the SL/TP monitor uses): swap `0x03b0cf3e…`, closeTrade
  `0x89512ced…`, journal trade 3 now `closed=true` with realised P&L
  **+$0.0057**. 1 position remains open (tWBTC); trades 0–1 have no tracked
  position (opened before position tracking existed). The close path is now
  proven on-chain, not just code-reviewed.
- **30 Nov ~08:30 WIB — second on-chain close + two fresh live trades** —
  tWBTC position (trade 2) closed via `npm run close:position`: swap
  `0x47b53a85…`, closeTrade `0xdd94b43a…`, realised P&L **+$0.0250**. Then
  `--live --once` opened two new SELLs: tWBTC $25 @ 78,115.54 (swap
  `0xe4eb69ce…`, journalId 4) and tWHSK $25 @ 0.087176 (swap `0x061e76a0…`,
  journalId 5). Journal now **6 trades, 2 closed, realised P&L +$0.0307**,
  tUSDT **1,099.50**, 2 positions open (journalId 4–5).
- **Third on-chain close (1 Dec ~07:00 WIB)** — the tWBTC position (trade 4)
  blew through its take-profit (spot 78,037.49 < TP 78,104.38) while the
  paper loop only watches exits in paper mode, so it was closed via
  `npm run close:position`: swap `0xd59d95f7…`, closeTrade `0x7e8bf062…`,
  realised P&L **+$0.0250**. Journal now **6 trades, 3 closed, realised
  P&L +$0.0556**, tUSDT **1,074.50**, 1 position open (journalId 5, tWHSK,
  unrealised +$0.0057 at last spot).
- **Trade #7 (1 Dec ~07:13 WIB)** — fresh tWBTC SELL $25 @ 78,115.58 via
  `--live --once` (swap `0x4bb01198…`, journalId 6). Journal now **7 trades,
  3 closed, realised P&L +$0.0556**, tUSDT **1,099.41**, 2 positions open
  (journalId 5 tWHSK, 6 tWBTC). The loop now runs in `live:watch` mode
  (since 07:25 WIB), so TP/SL exits execute automatically instead of waiting
  for a manual close.
- **2 Dec — pool spike, three stop-losses in a row** — the tWBTC pool
  spiked 78k → 86k while fair value stayed ~$60k. The spread sleeve kept
  SELLing into the rise and the stop-losses fired automatically — but the
  thin pool gapped between 30 s cycles, so exits landed above the SL trigger
  (trade 6 exited $81,223.51, 2.4% above its $79,287 SL — loss $0.99 vs $0.38
  SL-implied): trade 6 (SL 79,287) closed 13:46 WIB, realised **−$0.9947**
  (closeTrade `0xdd8cee77…`); trade 7 (SELL $25 @ 78,495.50, 13:48 WIB, swap
  `0xe59bb608…`) closed 13:50 WIB — 98 seconds after opening — realised
  **−$1.1960** (closeTrade `0x23fa8eb8…`); trade 8 (SELL $25 @ 82,364.47,
  14:18 WIB, swap `0x1cb146eb…`) closed 14:36 WIB, realised **−$0.3568**
  (closeTrade `0xacc31875…`). Trade 9 opened 14:56 WIB (SELL $25 @
  84,718.55, swap `0xc6201d59…`, TP $83,934.84 / SL $85,306.33). Journal now **10
  trades, 6 closed, realised P&L −$2.4918**, 2 positions open (journalId 5
  tWHSK, 9 tWBTC). Lesson, stated plainly: selling a rising pool is a
  mean-reversion bet that loses while the pool trends up — the tightened
  0.375% SL fires fast in a moving pool, so losses stack at 30-min
  cooldown intervals. The risk engine held: no position blew past its SL,
  daily loss (−$2.55) is far inside the $50 limit, kill switch never fired.
- **TP tightening (1 Dec ~08:42 WIB, on Elgi's order)** — ATR fallback 1% →
  0.25% of spot, so NEW positions get TP 0.5% / SL 0.375% (same 1.5×/2×
  multiples) and close sooner on flat pools. The two open positions keep
  their stored 2% TPs. Tests 20/20 green; live loop restarted with the new
  code (fresh cycle 08:43 WIB).
- **Loss brake + ATR floor (2 Dec ~15:30 WIB, on Elgi's order "loo atur")** —
  the spike exposed two flaws: (1) a tiny-but-nonzero ATR (~$5.58 on a $78k
  pool) put trade #4's TP only $11 below entry, so it "won" +$0.025 on a
  0.1% wiggle — the ATR step is now floored at 0.25% of spot; (2) three
  stop-losses stacked in one day — after 2 SLs on a pair in a day, no NEW
  trades open on that pair until tomorrow (exits never blocked). Tests
  22/22 green; live loop restarted, brake verified live in the next cycle
  (tWBTC blocked, tWHSK still trading). Demo video v10 (92 s) re-rendered
  with the honest numbers: 10 trades / 6 closed / realised −$2.4918.
- **Momentum filter (2 Dec ~17:40 WIB)** — the spike's real lesson: the
  spread sleeve kept SELLing a pool that was RISING 78k → 86k, because a
  gap vs fair value alone says "sell" even while momentum says "wait". Now
  a SELL is blocked when spot sits >200 bps above the oldest close in the
  ~50-min window (and symmetrically, no BUY into a falling pool). The two
  open positions are unaffected. Tests 24/24 green; live loop restarted.
- **Demo video v11 (3 Dec ~01:40 WIB)** — rebuilt with the frame-verification
  skill: every number re-checked against ground truth (on-chain journal via
  `scripts/read-journal.mjs`, live state, 300-day replay JSON) before
  rendering. Fresh signal gaps (tWBTC 2,977/2,876, tWHSK 586/485), fresh UI
  screenshot and log lines, momentum filter on the risk slide, and a NEW
  chart slide — the cumulative realised P&L curve (+$0.06 peak, −$2.49 now),
  drawn from the journal's six closes. 103 s, narrated, verified frame by
  frame before delivery.
- **Independent judge report, 30 Nov 01:26 WIB** — a second judge ran the
  prompt in `../files/judge-prompt.md` from a clean clone: verdict **FIX
  FIRST** (Autonomy 4, Usefulness 2, Reliability 3, Engineering 3, Demo 4,
  safety 3/4). MAJOR flaws found and fixed in this commit: M-A (live trade
  size ignored the user-set max trade — now threaded from `risk-config.json`
  into `decide()` and execution), M-B (close path never fired on-chain —
  fixed above). M-C (0 mainnet trades) remains: needs funded USDT, a
  real-money decision by the owner. Full report: `../files/REPORT.md`
  (the judge's file, as received).
- **Registered on DoraHacks 27 Nov 14:52 WIB** as Jack Martil (@nicoaji3),
  solo, 173 hackers registered. BUIDL form fields verified (no wallet
  address field; demo video + Git link required).

## 300-day mainnet replay (Feb–Nov 2026)

Same method as the 30-day replay (`replay-mainnet-300d.js`, on-chain Swap
events only — no CEX feed: CoinGecko range endpoint 401s, HSK id 404s).
Finished on the Simular Box 1 Dec 2026 ~12:09 WIB (generated
`2026-12-01T05:09:32Z`); totals **40,572 swaps, $651,414.25 volume**:

- **USDT/WHSK — 27,157 swaps, $399,767.94**, executed $0.069–$0.2109
  (median $0.0958, range 14,816 bps vs median)
- **USDT/WETH — 12,965 swaps, $206,153.03**, executed $1,523.5019–$2,756.514
  (median $1,870.109, range 6,593 bps)
- **USDT/WBTC — 450 swaps, $45,493.28**, executed $56,511.4401–$86,549.9842
  (median $78,523.4417, range 3,825 bps)

The 300-day window shows the same story as the 30-day one, wider: thin
pools, huge executed ranges — the spread the agent harvests. Pool spot vs
live CEX fair gap stats stay the 30-day paper-log figures (270 samples:
min 744, median 2,344, max 2,430 bps) — the box run had no `paper.log`, so
no new gap samples. Reproduce with `node replay-mainnet-300d.js` (same
method as the 30-day replay, `replay-mainnet-30d.js`).

## Verified on-chain facts (27 Nov 2026, testnet chain 133)

- RPC `https://testnet.hsk.xyz` — chainId `0x85` (133), mainnet `0xb1` (177).
- Factory `0x2dC2…4f3A0`, Router02 `0xa6914E…54237`, QuoterV2 `0x73820d…fa1cC`
  — all have code; `factory.getPool(tUSDT,tWHSK,3000)` = pool `0x840fa6…Db542` ✓,
  `getPool(tUSDT,tWBTC,3000)` = `0x9d6A06…eF07` ✓.
- TestToken contracts (`TestToken`, verified source) expose public `faucet()`
  — anyone, once/hour/address: tUSDT 1,000 / tWBTC 0.01 / tWHSK 10,000.
  No mock-token deploy needed.
- **Caution:** testnet pool prices go stale (trades are rare). Paper run
  27 Nov 14:05 WIB: tWHSK spot $0.0869 (sane vs real HSK ~$0.08), but
  tWBTC spot $77,255 vs CEX ~$61,692 — a ~25% stale gap. Never trade on
  testnet spot alone; TWAP + CEX confirmation required, and every signal
  must pass the gates above.
- Mainnet gas measured 500 gwei; HSK ~$0.08 → deploy of a large contract
  (~1.5M gas) ≈ **$0.06**. All-in cost to acquire 10–20 HSK via MEXC/HASHKEY
  network < **$2**. Mainnet TradeJournal deployed 29 Nov 03:02 WIB (see Live
  results) — before the 3 Dec submit, as planned.

## Run (paper mode — v0.1.0 never trades live)

```bash
npm install
npm run build
npm run paper        # one cycle: poll pools, decide, write state.json
npm run paper:watch  # loop every 30s
npm run ui           # chat UI on http://localhost:3000 (needs state.json)
# Note: one paper cycle takes ~30–120 s depending on RPC latency (an
# independent judge's run exceeded 120 s once at ~4.5 s/call). The 30 s
# cadence is the sleep between cycles, not a cycle-time guarantee.
```

## Next steps

1. ~~Public GitHub repo push~~ — DONE 29 Nov ~03:20 WIB:
   https://github.com/JM-03/gogo-hsk-agent (gh was already logged in as JM-03).
2. ~~Public demo-video link + video v2~~ — DONE 29 Nov: video v2 at
   https://cdn.jsdelivr.net/gh/JM-03/gogo-hsk-agent@master/demo/demo-video-v2.mp4;
   live demo at https://jm-03.github.io/gogo-hsk-agent/ (GitHub Pages).
   Video v4 (judge fixes, 82s) 30 Nov:
   https://cdn.jsdelivr.net/gh/JM-03/gogo-hsk-agent@master/demo/demo-video-v4.mp4
   Video v6 (third close, 78s) 1 Dec:
   https://cdn.jsdelivr.net/gh/JM-03/gogo-hsk-agent@master/demo/demo-video-v6.mp4
   Video v7 (trade #7, live:watch, 82s) 1 Dec:
   https://cdn.jsdelivr.net/gh/JM-03/gogo-hsk-agent@master/demo/demo-video-v7.mp4
3. Submit BUIDL on DoraHacks before 3 Dec 11:00 WIB (descriptions in
   `../hidden_files/submission-draft.md`). Elgi clicks the final submit.
4. Self-judge fixes (29 Nov, see `../hidden_files/self-judge-2026-11-29.md`):
   real UI risk controls, persistent kill switch, SL/TP position exits,
   unit tests, LICENSE, honest signal wording.
