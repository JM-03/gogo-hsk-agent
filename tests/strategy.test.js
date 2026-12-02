// Gogo HSK — strategy unit tests. Plain node:assert, no dependencies.
// Run: npm test (node --test tests/)
const assert = require("node:assert");
const { describe, it } = require("node:test");
const { decide, ema, adx, atr } = require("../dist/strategy.js");
const { freshState, checkTrade, settle, kill, rearm, loadRiskConfig, lossBrakeHit } = require("../dist/risk.js");

const CFG = { maxTradeUsdt: 25, dailyLossLimitUsdt: 50, maxExposureUsdt: 150, maxSlippageBps: 250 };

const closes = (n, start = 100, step = 0.1) =>
  Array.from({ length: n }, (_, i) => start + i * step);

describe("strategy v2", () => {
  it("rejects when there is not enough price history", () => {
    const s = decide({ closes: [100, 101], spot: 101, twap5m: 101, fairValue: 101 });
    assert.equal(s.side, "NONE");
    assert.match(s.reason, /not enough price history/);
  });

  it("rejects a spike: spot deviates from TWAP5m by > 100 bps", () => {
    const s = decide({ closes: closes(30), spot: 102, twap5m: 100, fairValue: 100 });
    assert.equal(s.side, "NONE");
    assert.match(s.reason, /spike/);
  });

  it("spread sleeve: pool far above fair value => SELL with edge over costs", () => {
    // spot 100, fair 90 => pool 1,000 bps above fair; bar = costs(60+25+16) + 300 = 401
    const s = decide({ closes: closes(30), spot: 100, twap5m: 100, fairValue: 90 });
    assert.equal(s.side, "SELL");
    assert.ok(s.edgeBps > 300, `edge ${s.edgeBps} should beat the 300 bps bar`);
    assert.ok(s.stopLoss > 100 && s.takeProfit < 100, "SELL: SL above spot, TP below spot");
  });

  it("spread sleeve: pool far below fair value => BUY with edge over costs", () => {
    const s = decide({ closes: closes(30), spot: 100, twap5m: 100, fairValue: 110 });
    assert.equal(s.side, "BUY");
    assert.ok(s.edgeBps > 300);
    assert.ok(s.stopLoss < 100 && s.takeProfit > 100, "BUY: SL below spot, TP above spot");
  });

  it("small gap below the bar => NONE (most ticks end here, by design)", () => {
    // gap 50 bps < costs (~101 bps) => no trade
    const s = decide({ closes: closes(30), spot: 100, twap5m: 100, fairValue: 100.5 });
    assert.equal(s.side, "NONE");
    assert.match(s.reason, /does not beat costs|no trend/);
  });

  it("no fair-value feed => NONE", () => {
    const s = decide({ closes: closes(30), spot: 100, twap5m: 100, fairValue: null });
    assert.equal(s.side, "NONE");
    assert.match(s.reason, /no fair-value feed/);
  });

  it("ema/adx/atr helpers behave sanely on a flat series", () => {
    const flat = Array(30).fill(100);
    assert.equal(ema(flat, 9)[29], 100);
    assert.equal(adx(flat).adx, 0);
    assert.equal(atr(flat), 0); // flat => ATR 0 => strategy falls back to 1% of spot
  });

  it("M-A: trade size moves the bar (gap 410 bps: SELL @ $25, NONE @ $10)", () => {
    // costBps = 60 fee + 25 buffer + gas(0.04/size)*10000: $25 => 101, bar 401;
    // $10 => 125, bar 425. A 410 bps gap clears the $25 bar but not the $10 bar.
    const base = { closes: closes(30), spot: 100, twap5m: 100, fairValue: 95.9 };
    assert.equal(decide({ ...base, tradeSizeUsd: 25 }).side, "SELL");
    assert.equal(decide({ ...base, tradeSizeUsd: 10 }).side, "NONE");
  });

  it("flat series: SL/TP fall back to 0.25% of spot (TP 0.5% / SL 0.375%)", () => {
    const s = decide({ closes: Array(30).fill(100), spot: 100, twap5m: 100, fairValue: 90 });
    assert.equal(s.side, "SELL");
    assert.equal(s.stopLoss, 100.375);
    assert.equal(s.takeProfit, 99.5);
  });

  it("ATR floor: tiny-but-nonzero ATR cannot pull TP/SL to ~$11 away (2 Dec bug)", () => {
    // closes rise 0.01/step => ATR 0.01; without the floor the TP would sit
    // $0.02 below spot and any wiggle "wins". Floor 0.25% of spot applies.
    const tiny = Array.from({ length: 30 }, (_, i) => 100 + i * 0.01);
    const s = decide({ closes: tiny, spot: 100, twap5m: 100, fairValue: 90 });
    assert.equal(s.side, "SELL");
    assert.equal(s.stopLoss, 100.375);  // 100 + 1.5 x 0.25
    assert.equal(s.takeProfit, 99.5);   // 100 - 2 x 0.25
  });

  it("rising series: SL/TP use real ATR (1.5x / 2x), not the 0.25% fallback", () => {
    // closes alternate 128/129: ATR = 1.0, but the 50-min trend is only
    // +78 bps, so the momentum filter does not block the SELL.
    // (A steady 100 -> 129 rise would be blocked — that is the filter's job.)
    const flatRise = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 128 : 129));
    const s = decide({ closes: flatRise, spot: 129, twap5m: 129, fairValue: 120 });
    assert.equal(s.side, "SELL");
    assert.equal(s.stopLoss, 130.5);  // 129 + 1.5x ATR
    assert.equal(s.takeProfit, 127);  // 129 - 2x ATR
  });

  it("momentum filter: no SELL into a rising pool (2 Dec spike lesson)", () => {
    // closes rise 100 -> 103 in 30 ticks (+300 bps/50min); the spread
    // sleeve would SELL the 1,262 bps gap, but the pool is trending up.
    const rising = Array.from({ length: 30 }, (_, i) => 100 + i * 0.1034);
    const s = decide({ closes: rising, spot: 103, twap5m: 103, fairValue: 90 });
    assert.equal(s.side, "NONE");
    assert.match(s.reason, /rising pool/);
  });

  it("momentum filter: no BUY into a falling pool (symmetric)", () => {
    const falling = Array.from({ length: 30 }, (_, i) => 103 - i * 0.1034);
    const s = decide({ closes: falling, spot: 100, twap5m: 100, fairValue: 110 });
    assert.equal(s.side, "NONE");
    assert.match(s.reason, /falling pool/);
  });

  it("trend sleeve: strong uptrend + moderate gap beats costs but not the strong bar", () => {
    // rising closes (ADX 100), spot 129, fair 132 => gap ~233 bps:
    // above costs (101) but below the strong bar (401) => BUY via trend sleeve.
    const s = decide({ closes: closes(30, 100, 1.0), spot: 129, twap5m: 129, fairValue: 132 });
    assert.equal(s.side, "BUY");
    assert.ok(s.edgeBps > 100, `edge ${s.edgeBps} should clear costs`);
  });
});

describe("risk gates (risk.ts)", () => {
  it("fresh state starts unkilled with zero P&L and exposure", () => {
    const st = freshState();
    assert.equal(st.killed, false);
    assert.equal(st.dayPnlUsdt, 0);
    assert.equal(st.exposureUsdt, 0);
    assert.equal(st.tradesToday, 0);
  });

  it("checkTrade passes a clean $25 trade", () => {
    assert.equal(checkTrade(freshState(), CFG, 25, 100), null);
  });

  it("checkTrade rejects size above the $25 cap", () => {
    assert.match(checkTrade(freshState(), CFG, 26, 100), /max trade/);
  });

  it("loss brake: no brake at 0-1 stop-losses, brake at 2, per pair only", () => {
    const st = freshState();
    assert.deepEqual(st.slToday, {});
    assert.equal(lossBrakeHit(st, "tWBTC/tUSDT"), false);
    st.slToday["tWBTC/tUSDT"] = 1;
    assert.equal(lossBrakeHit(st, "tWBTC/tUSDT"), false);
    assert.equal(lossBrakeHit(st, "tWHSK/tUSDT"), false);
    st.slToday["tWBTC/tUSDT"] = 2;
    assert.equal(lossBrakeHit(st, "tWBTC/tUSDT"), true);
    assert.equal(lossBrakeHit(st, "tWHSK/tUSDT"), false);
  });

  it("loadRiskConfig clamps a UI-set $100 max trade down to the $25 on-chain cap", () => {
    const cfg = loadRiskConfig(
      () => JSON.stringify({ maxTradeUsdt: 100, dailyLossLimitUsdt: 9999, maxExposureUsdt: 150, maxSlippageBps: 250 }),
      "risk-config.json"
    );
    assert.equal(cfg.maxTradeUsdt, 25);        // on-chain cap wins over any UI value
    assert.equal(cfg.dailyLossLimitUsdt, 500);  // daily-loss clamp
  });

  it("checkTrade rejects exposure above the $150 cap", () => {
    const st = freshState();
    st.exposureUsdt = 140;
    assert.match(checkTrade(st, CFG, 25, 100), /exposure/);
  });

  it("checkTrade rejects slippage above 250 bps", () => {
    assert.match(checkTrade(freshState(), CFG, 25, 251), /slippage/);
  });

  it("kill blocks trades until rearm", () => {
    const st = freshState();
    kill(st, "manual test");
    assert.equal(st.killed, true);
    assert.match(checkTrade(st, CFG, 25, 100), /KILL SWITCH/);
    rearm(st);
    assert.equal(st.killed, false);
    assert.equal(checkTrade(st, CFG, 25, 100), null);
  });

  it("settle auto-kills when the daily loss limit is breached", () => {
    const st = freshState();
    settle(st, CFG, -51, 25, true);
    assert.equal(st.dayPnlUsdt, -51);
    assert.equal(st.killed, true);
    assert.match(st.killReason, /daily loss/);
    assert.match(checkTrade(st, CFG, 25, 100), /KILL SWITCH/);
  });

  it("settle tracks exposure and trade count (open then close)", () => {
    const st = freshState();
    settle(st, CFG, 0.02, 25, true);
    assert.equal(st.exposureUsdt, 25);
    assert.equal(st.tradesToday, 1);
    settle(st, CFG, 0.02, 25, false);
    assert.equal(st.exposureUsdt, 0);
    assert.equal(st.tradesToday, 2);
    assert.equal(st.dayPnlUsdt, 0.04);
  });
});
