// Builds an execution-quality report for a wallet, or checks one swap by signature.

import { ATTRIBUTION } from "./coingecko.js";
import { loadCandles, lookup } from "./reference.js";
import { priceSwap, summarize } from "./report.js";
import { feeFromTransaction, swapFromTransaction, swapsFromRpc } from "./swaps.js";
import { WSOL } from "./known.js";

const DAY = 86400;

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) {
        const k = i++;
        try {
          out[k] = await fn(items[k], k);
        } catch {
          out[k] = null;
        }
      }
    }),
  );
  return out;
}

function needsFor(swaps) {
  const needs = new Map();
  const add = (m, t) => needs.set(m, [...(needs.get(m) ?? []), t]);
  for (const s of swaps) {
    if (!s.time) continue;
    add(s.sold.mint, s.time);
    add(s.bought.mint, s.time);
    add(WSOL, s.time); // to price the network fee
  }
  return needs;
}

async function priceAll(swaps, cg) {
  const { candles, errors } = await loadCandles(cg, needsFor(swaps));
  const rows = swaps.map((s) => {
    const sol = s.time ? lookup(candles.get(WSOL) ?? [], s.time) : null;
    return priceSwap(s, candles, sol?.price ?? null);
  });
  return { rows, candleErrors: Object.fromEntries(errors) };
}

export async function buildReport(wallet, { days = 7, max = 60 } = {}, { cg, rpc, now = Date.now() }) {
  const toSec = Math.floor(now / 1000);
  const fromSec = toSec - Math.min(30, days) * DAY;
  let swaps = [];
  let source = "coingecko";
  let sourceNote = null;
  try {
    swaps = (await cg.walletTrades(wallet, { fromSec, toSec, max })).filter((s) => !s.anomalous && s.time >= fromSec);
  } catch (err) {
    sourceNote = `Coingecko wallet trades unavailable (${err.message}); swaps were read from Solana RPC instead.`;
  }
  if (!swaps.length && rpc) {
    source = "solana-rpc";
    swaps = await swapsFromRpc(rpc, wallet, { sinceSec: fromSec, max });
  } else if (rpc) {
    // Confirm each swap on-chain and add its network fee.
    const txs = await mapLimit(swaps, 4, (s) => (s.signature ? rpc.getTransaction(s.signature) : null));
    swaps = swaps.map((s, i) => {
      const f = feeFromTransaction(txs[i]);
      return f ? { ...s, feeLamports: f.feeLamports, onchainOk: f.ok } : s;
    });
  }
  const { rows, candleErrors } = await priceAll(swaps, cg);
  const report = summarize(rows, { wallet, windowDays: days, source });
  return {
    ...report,
    sourceNote,
    candleErrors,
    method:
      "Market price = close of the last Coingecko 1-minute candle before the swap's minute, from each token's most liquid pool. Cost = value given minus value received at those prices. Swaps whose reference is more than 15 minutes old are left out of the totals.",
    attribution: ATTRIBUTION,
    generatedAt: new Date(now).toISOString(),
  };
}

export async function checkSwap(signature, { cg, rpc }) {
  const tx = await rpc.getTransaction(signature);
  if (!tx) return { found: false, signature };
  const keys = tx.transaction?.message?.accountKeys ?? [];
  const payer = typeof keys[0] === "string" ? keys[0] : keys[0]?.pubkey;
  const swap = swapFromTransaction(tx, payer, signature);
  if (!swap) return { found: true, isSwap: false, signature, wallet: payer, reason: "Not a one-for-one swap by the fee payer (or it failed)." };
  const { rows } = await priceAll([swap], cg);
  return { found: true, isSwap: true, wallet: payer, swap: rows[0], attribution: ATTRIBUTION };
}
