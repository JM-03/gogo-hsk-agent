// Gogo HSK — strategy unit tests. Plain node:assert, no dependencies.
// Run: npm test (node --test tests/)
const assert = require("node:assert");
const { describe, it } = require("node:test");
const { decide, ema, adx, atr } = require("../dist/strategy.js");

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
});
