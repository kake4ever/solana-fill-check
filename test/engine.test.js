import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, checkSwap } from "../src/engine.js";
import { normalizeWalletTrade } from "../src/coingecko.js";
import { createApp } from "../src/server.js";
import { WALLET, USDC, WSOL, BONK, T0, flatCandles, fakeCg, cgTrade, solToUsdcTx } from "./helpers.js";

const candles = { [WSOL]: flatCandles(60), [USDC]: flatCandles(1), [BONK]: flatCandles(0.00002) };
const trades = [
  cgTrade({ sig: "t1", time: T0 + 5, fromMint: WSOL, fromAmt: 1, toMint: USDC, toAmt: 59.7, dex: "orca" }),
  cgTrade({ sig: "t2", time: T0 + 65, fromMint: USDC, fromAmt: 100, toMint: BONK, toAmt: 4_800_000, dex: "pumpswap" }),
].map(normalizeWalletTrade);

const fakeRpc = (txs = {}) => ({
  async getTransaction(sig) {
    return txs[sig] ?? solToUsdcTx({ fee: 5000 });
  },
  async getSignaturesForAddress() {
    return Object.keys(txs).map((signature) => ({ signature, blockTime: T0, err: null }));
  },
});

test("buildReport prices Coingecko wallet trades and adds on-chain fees", async () => {
  const r = await buildReport(WALLET, { days: 7 }, { cg: fakeCg({ trades, candles }), rpc: fakeRpc(), now: (T0 + 3600) * 1000 });
  assert.equal(r.swapSource, "coingecko");
  assert.equal(r.totals.swapsCounted, 2);
  // t1: pool says 59.7 USDC but the wallet's on-chain balance got 59.4 -> cost 0.60, 0.30 of it outside the pool
  // t2: 100 given, 96 got -> 4.00 (on-chain tx is a different swap, so Coingecko amounts stay)
  assert.equal(r.totals.executionCostUsd, 4.6);
  assert.equal(r.totals.outsidePoolCostUsd, 0.3);
  assert.equal(r.totals.volumeUsd, 160);
  assert.equal(r.worst[0].signature, "t2");
  assert.equal(r.swaps[0].networkFeeSol, 0.000005);
  assert.equal(r.attribution, "Data by Coingecko API");
});

test("buildReport falls back to Solana RPC when Coingecko has no wallet trades", async () => {
  const r = await buildReport(WALLET, { days: 7 }, {
    cg: fakeCg({ failTrades: true, candles }),
    rpc: fakeRpc({ rpc1: solToUsdcTx({ time: T0 + 5 }) }),
    now: (T0 + 3600) * 1000,
  });
  assert.equal(r.swapSource, "solana-rpc");
  assert.match(r.sourceNote, /Solana RPC/);
  assert.equal(r.totals.swapsCounted, 1);
  assert.equal(r.totals.executionCostUsd, 0.6);
});

test("checkSwap prices one transaction", async () => {
  const out = await checkSwap("sigX", { cg: fakeCg({ candles }), rpc: fakeRpc({ sigX: solToUsdcTx({ time: T0 + 5 }) }) });
  assert.equal(out.isSwap, true);
  assert.equal(out.wallet, WALLET);
  assert.equal(out.swap.costBps, 100);
});

test("server validates input and serves reports", async () => {
  const app = createApp(
    { port: 0, coingeckoApiKey: "test", coingeckoPlan: "pro", rpcUrls: [], reportsPerHourPerIp: 2, cacheMinutes: 1, maxSwaps: 60 },
    { cg: fakeCg({ trades, candles }), rpc: fakeRpc() },
  );
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/report/not-an-address`)).status, 400);
    const ok = await fetch(`${base}/api/report/${WALLET}?days=7`);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.wallet, WALLET);
    assert.equal((await fetch(`${base}/api/report/${WALLET}?days=7`)).status, 200);
    // the repeat above was served from cache and not counted
    assert.equal((await fetch(`${base}/api/report/${WALLET}?days=3`)).status, 200);
    assert.equal((await fetch(`${base}/api/report/${WALLET}?days=1`)).status, 429);
    const llms = await (await fetch(`${base}/llms.txt`)).text();
    assert.match(llms, /Data by Coingecko API/);
  } finally {
    srv.close();
  }
});

test("buildReport uses the wallet's on-chain amounts and splits fees taken outside the pool", async () => {
  // Coingecko pool trade: 1 SOL -> 60 USDC. On-chain the wallet only received 59.4 (bot fee 0.6).
  const t = [cgTrade({ sig: "b1", time: T0 + 5, fromMint: WSOL, fromAmt: 1, toMint: USDC, toAmt: 60, dex: "pumpswap" })].map(normalizeWalletTrade);
  const r = await buildReport(WALLET, { days: 7 }, {
    cg: fakeCg({ trades: t, candles }),
    rpc: fakeRpc({ b1: solToUsdcTx({ time: T0 + 5, usdcGot: 59.4 }) }),
    now: (T0 + 3600) * 1000,
  });
  assert.equal(r.swaps[0].dex, "PumpSwap");
  assert.equal(r.swaps[0].costUsd, 0.6);
  assert.equal(r.swaps[0].outsidePoolCostUsd, 0.6);
  assert.equal(r.totals.outsidePoolCostUsd, 0.6);
  assert.ok(r.findings.some((f) => f.includes("never reached the pool")));
});

test("SOL is priced from the reference pool when the client supports it", async () => {
  const cg = fakeCg({ trades, candles });
  let poolCalls = 0;
  cg.poolMinuteCandles = async (pool, mint, { beforeSec }) => {
    poolCalls++;
    return { candles: flatCandles(61).filter((c) => c.t < beforeSec).slice(-1000), base: { symbol: mint === WSOL ? "SOL" : "USDC" } };
  };
  const r = await buildReport(WALLET, { days: 7 }, { cg, rpc: fakeRpc(), now: (T0 + 3600) * 1000 });
  assert.ok(poolCalls > 0);
  assert.equal(r.swaps[0].marketPrice.sold, 61);
});

test("multi-leg transactions keep Coingecko's pool amounts", async () => {
  // Pool leg: 15 SOL -> 900 USDC. Wallet net (arbitrage): 1 SOL -> 59.4 USDC. Not the same trade.
  const t = [cgTrade({ sig: "arb", time: T0 + 5, fromMint: WSOL, fromAmt: 15, toMint: USDC, toAmt: 900, dex: "orca" })].map(normalizeWalletTrade);
  const r = await buildReport(WALLET, { days: 7 }, {
    cg: fakeCg({ trades: t, candles }),
    rpc: fakeRpc({ arb: solToUsdcTx({ time: T0 + 5, usdcGot: 59.4 }) }),
    now: (T0 + 3600) * 1000,
  });
  assert.equal(r.swaps[0].sold.amount, 15);
  assert.equal(r.swaps[0].outsidePoolCostUsd, null);
  assert.equal(r.swaps[0].costUsd, 0);
});

test("checkSwap splits fees outside the pool using Coingecko's record of the same trade", async () => {
  const t = [cgTrade({ sig: "one", time: T0 + 5, fromMint: WSOL, fromAmt: 1, toMint: USDC, toAmt: 60, dex: "pumpswap" })].map(normalizeWalletTrade);
  const out = await checkSwap("one", { cg: fakeCg({ trades: t, candles }), rpc: fakeRpc({ one: solToUsdcTx({ time: T0 + 5, usdcGot: 59.4 }) }) });
  assert.equal(out.swap.outsidePoolCostUsd, 0.6);
  assert.equal(out.swap.dex, "PumpSwap");
});
