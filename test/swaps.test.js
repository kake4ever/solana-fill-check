import { test } from "node:test";
import assert from "node:assert/strict";
import { swapFromTransaction } from "../src/swaps.js";
import { normalizeWalletTrade } from "../src/coingecko.js";
import { WALLET, USDC, WSOL, BONK, T0, solToUsdcTx, cgTrade } from "./helpers.js";

test("swapFromTransaction reads a SOL -> USDC swap and adds the fee back", () => {
  const s = swapFromTransaction(solToUsdcTx(), WALLET, "sig1");
  assert.equal(s.sold.mint, WSOL);
  assert.ok(Math.abs(s.sold.amount - 1) < 1e-9);
  assert.equal(s.bought.mint, USDC);
  assert.ok(Math.abs(s.bought.amount - 59.4) < 1e-9);
  assert.equal(s.feeLamports, 10000);
  assert.equal(s.dex, "Jupiter → Raydium AMM");
  assert.equal(s.time, T0);
});

test("swapFromTransaction ignores failed and non-swap transactions", () => {
  const failed = solToUsdcTx();
  failed.meta.err = { InstructionError: [0, "Custom"] };
  assert.equal(swapFromTransaction(failed, WALLET, "x"), null);
  const transfer = solToUsdcTx({ usdcGot: 0 });
  assert.equal(swapFromTransaction(transfer, WALLET, "y"), null);
});

test("swapFromTransaction drops rent-sized SOL next to a token-for-token swap", () => {
  const tx = solToUsdcTx({ solSpent: 0.00204, usdcGot: 0 });
  tx.meta.preTokenBalances = [
    { mint: USDC, owner: WALLET, uiTokenAmount: { uiAmountString: "100" } },
  ];
  tx.meta.postTokenBalances = [
    { mint: USDC, owner: WALLET, uiTokenAmount: { uiAmountString: "0" } },
    { mint: BONK, owner: WALLET, uiTokenAmount: { uiAmountString: "5000000" } },
  ];
  const s = swapFromTransaction(tx, WALLET, "z");
  assert.equal(s.sold.mint, USDC);
  assert.equal(s.bought.mint, BONK);
  assert.ok(s.otherSol < 0);
});

test("normalizeWalletTrade maps Coingecko fields", () => {
  const n = normalizeWalletTrade(cgTrade({ sig: "abc", time: T0, fromMint: USDC, fromAmt: 50, toMint: BONK, toAmt: 2e6 }));
  assert.equal(n.signature, "abc");
  assert.equal(n.time, T0);
  assert.equal(n.sold.mint, USDC);
  assert.equal(n.sold.amount, 50);
  assert.equal(n.bought.amount, 2e6);
  assert.equal(n.dex, "Raydium");
});

test("ownerDeltas adds back rent for a token account opened in the swap", async () => {
  const { ownerDeltas } = await import("../src/swaps.js");
  const tx = solToUsdcTx({ solSpent: 1.00203928, usdcGot: 59.4 });
  // USDC account is new: no pre balance, rent sits in its lamports
  tx.meta.preTokenBalances = [];
  tx.meta.postTokenBalances = [{ accountIndex: 1, mint: USDC, owner: WALLET, uiTokenAmount: { uiAmountString: "59.4", amount: "59400000" } }];
  tx.meta.preBalances = [5e9, 0];
  tx.meta.postBalances = [5e9 - 1002039280 - 10000, 2039280];
  const { deltas, rentLamports } = ownerDeltas(tx, WALLET);
  assert.equal(rentLamports, 2039280);
  assert.ok(Math.abs(deltas.get(WSOL) + 1) < 1e-9);
  assert.ok(Math.abs(deltas.get(USDC) - 59.4) < 1e-9);
});
