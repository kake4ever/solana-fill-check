// Execution-quality math. For each swap:
//   given  = amount sold   x market price of the sold token   (just before the swap)
//   got    = amount bought x market price of the bought token (just before the swap)
//   cost   = given - got   (USD lost to DEX fees, price impact, slippage and MEV, at market prices)
//   costBps = cost / given x 10,000
// Network fees are added separately from the on-chain transaction.

import { lookup } from "./reference.js";
import { symbolOf, WSOL, USDC, USDT } from "./known.js";

const BASES = new Set([WSOL, USDC, USDT]);

export const CONFIDENCE = { high: 2, medium: 15 }; // max stale minutes for each level
// When a token's price swings more than this within the swap's own minute, the market move
// can't be told apart from the cost of the fill, so the swap is shown but not totalled.
export const VOLATILE_RANGE = 0.1;

function confidence(a, b) {
  const worst = Math.max(a.staleMinutes, b.staleMinutes);
  if (worst <= CONFIDENCE.high) return "high";
  if (worst <= CONFIDENCE.medium) return "medium";
  return "low";
}

const round = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

export function priceSwap(swap, candlesByMint, solRef) {
  const row = {
    signature: swap.signature,
    time: swap.time,
    dex: swap.dex,
    pool: swap.pool,
    sold: { ...swap.sold, symbol: symbolOf(swap.sold.mint, swap.sold.symbol) },
    bought: { ...swap.bought, symbol: symbolOf(swap.bought.mint, swap.bought.symbol) },
    priced: false,
  };
  if (!swap.time || !swap.sold.amount || !swap.bought.amount) return { ...row, reason: "Missing amounts or time." };
  const a = lookup(candlesByMint.get(swap.sold.mint) ?? [], swap.time);
  const b = lookup(candlesByMint.get(swap.bought.mint) ?? [], swap.time);
  if (!a || !b || !a.price || !b.price) {
    return { ...row, reason: `No Coingecko market price before this swap for ${!a || !a.price ? row.sold.symbol : row.bought.symbol}.` };
  }
  const given = swap.sold.amount * a.price;
  const got = swap.bought.amount * b.price;
  const cost = given - got;
  const costBps = given > 0 ? (cost / given) * 10000 : null;
  // Price the swap actually got for the bought token, in USD, valuing what was given at market.
  const fillPrice = given / swap.bought.amount;
  // Range check on the traded asset (the side that isn't SOL or a stablecoin): the price the pool
  // gave for it, valuing the other side at market, against the asset's own high/low in the swap's
  // minute. Pool amounts are used, so fees taken outside the pool don't count. Only a fill more
  // than 1% past the minute's range is flagged.
  const pool = swap.poolAmounts ?? { sold: swap.sold.amount, bought: swap.bought.amount };
  const sellingAsset = BASES.has(swap.bought.mint) && !BASES.has(swap.sold.mint);
  const asset = sellingAsset ? a : b;
  const assetFill = sellingAsset ? (pool.bought * b.price) / pool.sold : (pool.sold * a.price) / pool.bought;
  const rangeUsable = asset.during && asset.during.volume !== null && asset.during.high > asset.during.low;
  const insideMinuteRange = rangeUsable ? assetFill >= asset.during.low * 0.99 && assetFill <= asset.during.high * 1.01 : null;
  const swing = (r) => (r && r.low > 0 ? r.high / r.low - 1 : 0);
  const volatileMinute = Math.max(swing(a.during), swing(b.during)) > VOLATILE_RANGE;
  const feeUsd = swap.feeLamports && solRef ? (swap.feeLamports / 1e9) * solRef : null;
  // Fees taken outside the pool: the wallet gave more, or got less, than the pool trade shows.
  const outside = swap.poolAmounts
    ? (swap.sold.amount - swap.poolAmounts.sold) * a.price + (swap.poolAmounts.bought - swap.bought.amount) * b.price
    : null;
  return {
    ...row,
    priced: true,
    valueGivenUsd: round(given),
    valueGotUsd: round(got),
    costUsd: round(cost),
    costBps: round(costBps, 1),
    marketPrice: { sold: a.price, bought: b.price },
    reference: {
      sold: { candleTime: a.candleTime, staleMinutes: a.staleMinutes },
      bought: { candleTime: b.candleTime, staleMinutes: b.staleMinutes },
    },
    fillPriceUsd: fillPrice,
    boughtMinuteRange: b.during ? { low: b.during.low, high: b.during.high } : null,
    rangeCheck: rangeUsable ? { token: sellingAsset ? "sold" : "bought", fillPriceUsd: assetFill, low: asset.during.low, high: asset.during.high } : null,
    insideMinuteRange,
    staleMinutes: Math.max(a.staleMinutes, b.staleMinutes),
    volatileMinute,
    confidence: confidence(a, b),
    outsidePoolCostUsd: round(outside),
    poolAmounts: swap.poolAmounts ?? null,
    route: swap.dexRoute ?? null,
    networkFeeUsd: round(feeUsd, 4),
    networkFeeSol: swap.feeLamports ? swap.feeLamports / 1e9 : null,
  };
}

function bucketOf(usd) {
  if (usd < 100) return "under $100";
  if (usd < 1000) return "$100 – $1k";
  if (usd < 10000) return "$1k – $10k";
  return "$10k+";
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function group(rows, keyFn) {
  const map = new Map();
  for (const r of rows) {
    const k = keyFn(r) ?? "unknown";
    const g = map.get(k) ?? { key: k, swaps: 0, volumeUsd: 0, costUsd: 0 };
    g.swaps++;
    g.volumeUsd += r.valueGivenUsd;
    g.costUsd += r.costUsd;
    map.set(k, g);
  }
  return [...map.values()]
    .map((g) => ({ ...g, volumeUsd: round(g.volumeUsd), costUsd: round(g.costUsd), costBps: g.volumeUsd ? round((g.costUsd / g.volumeUsd) * 10000, 1) : null }))
    .sort((x, y) => y.volumeUsd - x.volumeUsd);
}

export function summarize(rows, { wallet, windowDays, source }) {
  const priced = rows.filter((r) => r.priced);
  const referenced = priced.filter((r) => r.confidence !== "low");
  const counted = referenced.filter((r) => !r.volatileMinute);
  const volume = counted.reduce((s, r) => s + r.valueGivenUsd, 0);
  const cost = counted.reduce((s, r) => s + r.costUsd, 0);
  const fees = priced.reduce((s, r) => s + (r.networkFeeUsd ?? 0), 0);
  // Fees taken outside the pool don't depend on where the market went, so volatile minutes count here.
  const withPool = referenced.filter((r) => r.outsidePoolCostUsd !== null && r.outsidePoolCostUsd !== undefined);
  const outsidePool = withPool.reduce((s, r) => s + r.outsidePoolCostUsd, 0);
  const worst = [...counted].sort((x, y) => y.costUsd - x.costUsd).slice(0, 5);
  const byDex = group(counted, (r) => r.dex);
  const bySize = group(counted, (r) => bucketOf(r.valueGivenUsd));
  const outside = counted.filter((r) => r.insideMinuteRange === false).length;
  const totals = {
    swapsFound: rows.length,
    swapsPriced: priced.length,
    swapsCounted: counted.length,
    lowConfidence: priced.length - referenced.length,
    volatileMinutes: referenced.length - counted.length,
    volumeUsd: round(volume),
    executionCostUsd: round(cost),
    executionCostBps: volume ? round((cost / volume) * 10000, 1) : null,
    medianCostBps: round(median(counted.map((r) => r.costBps)), 1),
    networkFeesUsd: round(fees, 4),
    fillsOutsideMinuteRange: outside,
    outsidePoolCostUsd: withPool.length ? round(outsidePool) : null,
    swapsWithPoolSplit: withPool.length,
  };
  return {
    wallet,
    windowDays,
    swapSource: source,
    totals,
    findings: findings(totals, byDex, bySize, worst),
    byDex,
    bySize,
    worst,
    swaps: rows,
  };
}

const usd = (v) => {
  const a = Math.abs(v);
  if (a > 0 && a < 0.01) return `$${a.toPrecision(2)}`;
  return `$${a.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
};
const bps = (v) => `${(v / 100).toFixed(2)}%`;

export function findings(t, byDex, bySize, worst) {
  const out = [];
  if (!t.swapsCounted) {
    out.push("No swaps could be priced with enough confidence in this window.");
    return out;
  }
  if (t.executionCostUsd >= 0)
    out.push(
      `Across ${t.swapsCounted} swaps worth ${usd(t.volumeUsd)}, this wallet gave up ${usd(t.executionCostUsd)} to fees, price impact and slippage: ${bps(t.executionCostBps)} of volume, before ${usd(t.networkFeesUsd)} in network fees.`,
    );
  else
    out.push(
      `Across ${t.swapsCounted} swaps worth ${usd(t.volumeUsd)}, this wallet filled ${usd(t.executionCostUsd)} better than the market price a minute before (${bps(-t.executionCostBps)} of volume): it tends to trade against moves, as market makers and arbitrage bots do. Network fees: ${usd(t.networkFeesUsd)}.`,
    );
  if (t.outsidePoolCostUsd !== null && t.outsidePoolCostUsd > Math.max(0.01, (t.volumeUsd ?? 0) * 0.0005)) {
    out.push(
      `${usd(t.outsidePoolCostUsd)} never reached the pool across ${t.swapsWithPoolSplit} swap${t.swapsWithPoolSplit > 1 ? "s" : ""}: it was taken on the way, by a trading bot, app fee or tip, on top of the pool's own price.`,
    );
  }
  const dexes = byDex.filter((d) => d.swaps >= 2 && d.costBps !== null);
  if (dexes.length >= 2) {
    const best = [...dexes].sort((a, b) => a.costBps - b.costBps)[0];
    const worstDex = [...dexes].sort((a, b) => b.costBps - a.costBps)[0];
    if (worstDex.costBps - best.costBps >= 20)
      out.push(`Fills on ${worstDex.key} cost ${bps(worstDex.costBps)} of volume, against ${bps(best.costBps)} on ${best.key}.`);
  }
  const small = bySize.find((b) => b.key === "under $100");
  if (small && small.swaps >= 2 && small.swaps < t.swapsCounted && t.executionCostBps > 0 && small.costBps > t.executionCostBps * 1.5)
    out.push(`Small swaps (under $100) cost ${bps(small.costBps)}: fixed fees weigh more on small trades.`);
  const bad = worst.filter((r) => r.costBps >= 200);
  if (bad.length)
    out.push(
      `${bad.length} swap${bad.length > 1 ? "s" : ""} lost 2% or more. The worst: ${bad[0].sold.symbol} → ${bad[0].bought.symbol}, ${usd(bad[0].costUsd)} (${bps(bad[0].costBps)}).`,
    );
  if (t.fillsOutsideMinuteRange)
    out.push(`${t.fillsOutsideMinuteRange} fill${t.fillsOutsideMinuteRange > 1 ? "s were" : " was"} more than 1% past the high–low range of the token's main pool for that minute: a sign of a stale quote, a thin pool or a sandwich.`);
  if (t.volatileMinutes)
    out.push(
      `${t.volatileMinutes} swap${t.volatileMinutes > 1 ? "s" : ""} happened in a minute when the token's price swung more than 10%: the move can't be told apart from the cost of the fill, so ${t.volatileMinutes > 1 ? "they are" : "it is"} listed but not in the totals.`,
    );
  if (t.lowConfidence) out.push(`${t.lowConfidence} swap${t.lowConfidence > 1 ? "s" : ""} in thinly traded tokens had no recent market price and are left out of the totals.`);
  return out;
}

export { WSOL };
