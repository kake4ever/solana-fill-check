import { test } from "node:test";
import assert from "node:assert/strict";
import { lookup } from "../src/reference.js";
import { priceSwap, summarize } from "../src/report.js";
import { T0, flatCandles, USDC, WSOL, BONK } from "./helpers.js";

test("lookup uses the last candle before the swap minute", () => {
  const candles = [
    { t: T0 - 180, c: 1 },
    { t: T0 - 60, c: 2, h: 2, l: 2 },
    { t: T0, c: 3, h: 3.5, l: 2.5 },
  ];
  const r = lookup(candles, T0 + 30);
  assert.equal(r.price, 2);
  assert.equal(r.staleMinutes, 0);
  assert.deepEqual([r.during.low, r.during.high], [2.5, 3.5]);
  assert.equal(lookup(candles, T0 - 200), null);
  assert.equal(lookup([{ t: T0 - 600, c: 5 }], T0).staleMinutes, 9);
});

test("priceSwap: cost is value given minus value got at market", () => {
  const candles = new Map([
    [WSOL, flatCandles(60)],
    [USDC, flatCandles(1)],
  ]);
  const row = priceSwap(
    { signature: "s", time: T0 + 10, dex: "Jupiter", sold: { mint: WSOL, amount: 1 }, bought: { mint: USDC, amount: 59.4 }, feeLamports: 10000 },
    candles,
    60,
  );
  assert.equal(row.priced, true);
  assert.equal(row.valueGivenUsd, 60);
  assert.equal(row.valueGotUsd, 59.4);
  assert.equal(row.costUsd, 0.6);
  assert.equal(row.costBps, 100);
  assert.equal(row.confidence, "high");
  assert.equal(row.networkFeeUsd, 0.0006);
  assert.equal(row.sold.symbol, "SOL");
  // paid 60/59.4 = $1.0101 per USDC: above the minute's high of $1.005, but within the 1% margin
  assert.equal(row.insideMinuteRange, true);
  // paid 60/57 = $1.0526 per USDC: more than 1% past the high
  const far = priceSwap({ signature: "s2", time: T0 + 10, sold: { mint: WSOL, amount: 1 }, bought: { mint: USDC, amount: 57 } }, candles, 60);
  assert.equal(far.insideMinuteRange, false);
});

test("priceSwap flags a fill outside the minute range and stale references", () => {
  const candles = new Map([
    [USDC, flatCandles(1)],
    [BONK, flatCandles(0.00002, { from: T0 - 7200, to: T0 - 1800 })],
  ]);
  const row = priceSwap({ signature: "x", time: T0, sold: { mint: USDC, amount: 100 }, bought: { mint: BONK, amount: 4_000_000 } }, candles, null);
  // fill price 100/4e6 = 0.000025 vs market 0.00002 -> 20% worse, no minute candle at T0
  assert.equal(row.costBps, 2000);
  assert.equal(row.confidence, "low");
  assert.equal(row.insideMinuteRange, null);
});

test("priceSwap reports missing prices instead of guessing", () => {
  const row = priceSwap({ signature: "y", time: T0, sold: { mint: USDC, amount: 1 }, bought: { mint: BONK, amount: 1 } }, new Map([[USDC, flatCandles(1)]]), null);
  assert.equal(row.priced, false);
  assert.match(row.reason, /No Coingecko market price/);
});

test("summarize: totals exclude low-confidence rows and findings name the worst fill", () => {
  const mk = (cost, given, dex, conf = "high") => ({
    priced: true, confidence: conf, valueGivenUsd: given, costUsd: cost, costBps: (cost / given) * 1e4, dex,
    sold: { symbol: "USDC" }, bought: { symbol: "BONK" }, networkFeeUsd: 0.001, insideMinuteRange: true,
  });
  const rows = [mk(1, 1000, "Jupiter"), mk(2, 1000, "Jupiter"), mk(30, 1000, "Pump.fun"), mk(25, 500, "Pump.fun"), mk(500, 1000, "Pump.fun", "low")];
  const r = summarize(rows, { wallet: "W", windowDays: 7, source: "coingecko" });
  assert.equal(r.totals.swapsCounted, 4);
  assert.equal(r.totals.lowConfidence, 1);
  assert.equal(r.totals.volumeUsd, 3500);
  assert.equal(r.totals.executionCostUsd, 58);
  assert.equal(r.totals.executionCostBps, 165.7);
  assert.equal(r.worst[0].costUsd, 30);
  assert.ok(r.findings[0].includes("$58.00"));
  assert.ok(r.findings.some((f) => f.includes("Pump.fun") && f.includes("Jupiter")));
  assert.ok(r.findings.some((f) => f.includes("lost 2% or more")));
  assert.ok(r.findings.some((f) => f.includes("left out of the totals")));
});

test("a swap in a minute that swung more than 10% is listed but not totalled", () => {
  const candles = new Map([
    [USDC, flatCandles(1)],
    [BONK, flatCandles(0.00002, { low: 0.9, high: 1.2 })],
  ]);
  const row = priceSwap({ signature: "v", time: T0, sold: { mint: USDC, amount: 100 }, bought: { mint: BONK, amount: 4_000_000 } }, candles, null);
  assert.equal(row.volatileMinute, true);
  const r = summarize([row], { wallet: "W", windowDays: 7, source: "coingecko" });
  assert.equal(r.totals.swapsCounted, 0);
  assert.equal(r.totals.volatileMinutes, 1);
});

test("range check on a sell looks at the token sold, not at SOL", () => {
  const candles = new Map([
    [WSOL, flatCandles(60)],
    [BONK, flatCandles(0.00002, { low: 0.98, high: 1.02 })],
  ]);
  // Sell 5M BONK ($100 at market) for 1.65 SOL ($99): implied BONK price 0.0000198, inside its range.
  const row = priceSwap({ signature: "s", time: T0 + 5, sold: { mint: BONK, amount: 5_000_000 }, bought: { mint: WSOL, amount: 1.65 } }, candles, 60);
  assert.equal(row.rangeCheck.token, "sold");
  assert.equal(row.insideMinuteRange, true);
});
