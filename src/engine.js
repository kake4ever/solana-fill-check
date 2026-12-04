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
  const { candles, errors, symbols = new Map() } = await loadCandles(cg, needsFor(swaps));
  const rows = swaps.map((s) => {
    const sol = s.time ? lookup(candles.get(WSOL) ?? [], s.time) : null;
    const named = {
      ...s,
      sold: { ...s.sold, symbol: s.sold.symbol ?? symbols.get(s.sold.mint) },
      bought: { ...s.bought, symbol: s.bought.symbol ?? symbols.get(s.bought.mint) },
    };
    return priceSwap(named, candles, sol?.price ?? null);
  });
  return { rows, candleErrors: Object.fromEntries(errors) };
}

export async function buildReport(wallet, { days = 7, max = 60 } = {}, { cg, rpc, now = Date.now() }) {
  const toSec = Math.floor(now / 1000);
  const fromSec = toSec - Math.min(30, days) * DAY;
  let swaps = [];
  let source = "coingecko";
  let sourceNote = null;
  let rpcMisses = 0;
  try {
    swaps = (await cg.walletTrades(wallet, { fromSec, toSec, max })).filter((s) => !s.anomalous && s.time >= fromSec);
  } catch (err) {
    sourceNote = `Coingecko wallet trades unavailable (${err.message}); swaps were read from Solana RPC instead.`;
  }
  if (!swaps.length && rpc) {
    source = "solana-rpc";
    swaps = await swapsFromRpc(rpc, wallet, { sinceSec: fromSec, max });
  } else if (rpc) {
    // Confirm each swap on-chain. Where the wallet's own balance changes show the same trade,
    // use them: they include fees taken outside the pool (trading bots, apps, tips), which the
    // pool-level trade does not show. Coingecko's pool amounts are kept for the split.
    const txs = await mapLimit(swaps, 2, (s) => (s.signature ? rpc.getTransaction(s.signature) : null));
    // A transaction with several pool legs (routes, arbitrage) shows only the net result in the
    // wallet's balances, so its legs keep Coingecko's pool amounts.
    const legs = new Map();
    for (const s of swaps) legs.set(s.signature, (legs.get(s.signature) ?? 0) + 1);
    const close = (a, b) => a > 0 && b > 0 && Math.abs(a / b - 1) <= 0.1;
    swaps = swaps.map((s, i) => {
      const tx = txs[i];
      if (!tx) {
        rpcMisses++;
        return s;
      }
      const f = feeFromTransaction(tx);
      const oc = swapFromTransaction(tx, wallet, s.signature);
      const base = { ...s, onchainOk: f.ok, feeLamports: oc ? oc.feeLamports : f.feeLamports };
      const sameTrade =
        oc &&
        legs.get(s.signature) === 1 &&
        oc.sold.mint === s.sold.mint &&
        oc.bought.mint === s.bought.mint &&
        close(oc.sold.amount, s.sold.amount) &&
        close(oc.bought.amount, s.bought.amount);
      if (sameTrade) {
        return {
          ...base,
          poolAmounts: { sold: s.sold.amount, bought: s.bought.amount },
          sold: { ...s.sold, amount: oc.sold.amount },
          bought: { ...s.bought, amount: oc.bought.amount },
          dexRoute: oc.dex,
        };
      }
      return base;
    });
  }
  const { rows, candleErrors } = await priceAll(swaps, cg);
  const report = summarize(rows, { wallet, windowDays: days, source });
  return {
    ...report,
    sourceNote,
    candleErrors,
    rpcMisses,
    method:
      "Market price = close of the last Coingecko 1-minute candle before the swap's minute, from each token's most liquid pool. Cost = value the wallet gave minus value it received at those prices, using the wallet's on-chain balance changes (token-account rent excluded, since it is refundable). The part taken outside the pool (bot, app or tip fees) is the gap between the wallet's amounts and Coingecko's pool-level trade. SOL is priced from the Orca SOL/USDC pool; USDC and USDT at $1.00. Swaps whose reference is more than 15 minutes old are left out of the totals.",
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
  // Look up Coingecko's pool-level record of the same trade, to split off fees taken outside the pool.
  let priced = swap;
  if (swap.time) {
    try {
      const trades = await cg.walletTrades(payer, { fromSec: swap.time - 600, toSec: swap.time + 600, max: 300 });
      const legs = trades.filter((t) => t.signature === signature);
      const leg = legs.length === 1 ? legs[0] : null;
      const close = (a, b) => a > 0 && b > 0 && Math.abs(a / b - 1) <= 0.1;
      if (leg && leg.sold.mint === swap.sold.mint && leg.bought.mint === swap.bought.mint && close(leg.sold.amount, swap.sold.amount) && close(leg.bought.amount, swap.bought.amount)) {
        priced = { ...swap, pool: leg.pool, poolAmounts: { sold: leg.sold.amount, bought: leg.bought.amount }, dexRoute: swap.dex, dex: leg.dex ?? swap.dex };
      }
    } catch {
      // Without Coingecko's pool record the swap is still priced; it just has no outside-pool split.
    }
  }
  const { rows } = await priceAll([priced], cg);
  return { found: true, isSwap: true, wallet: payer, swap: rows[0], attribution: ATTRIBUTION };
}
