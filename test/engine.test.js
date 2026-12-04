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
  // t1: 60 given, 59.7 got -> 0.30; t2: 100 given, 96 got -> 4.00
  assert.equal(r.totals.executionCostUsd, 4.3);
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
    assert.equal((await fetch(`${base}/api/report/${WALLET}?days=3`)).status, 429);
    const llms = await (await fetch(`${base}/llms.txt`)).text();
    assert.match(llms, /Data by Coingecko API/);
  } finally {
    srv.close();
  }
});
