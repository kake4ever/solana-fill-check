// Market reference prices from Coingecko minute candles.
// For a swap at time t (minute m), the reference is the close of the last candle that ended
// before minute m started: the market price just before the swap, untouched by the swap itself.
// The candle of minute m (which includes the swap) gives the low/high range for a sanity check.

const MINUTE = 60;
const MAX_WINDOWS_PER_TOKEN = 8; // 8 x 1000 candles; enough for a week of an active token

export function minuteOf(t) {
  return Math.floor(t / MINUTE) * MINUTE;
}

// Pure lookup on sorted candles (ascending by t).
export function lookup(candles, t) {
  const m = minuteOf(t);
  let before = null;
  let during = null;
  let lo = 0;
  let hi = candles.length - 1;
  // binary search for last candle with c.t < m
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].t < m) {
      before = candles[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const idx = before ? candles.indexOf(before) + 1 : 0;
  if (candles[idx] && candles[idx].t === m) during = candles[idx];
  if (!before) return null;
  return {
    price: before.c,
    candleTime: before.t,
    staleMinutes: Math.round((m - before.t) / MINUTE) - 1, // 0 = the minute right before the swap
    during: during ? { low: during.l, high: during.h, close: during.c, volume: during.v } : null,
  };
}

import { REFERENCE_POOLS, PEGGED_USD } from "./known.js";

// Candle source for a token: a fixed deep pool for SOL/USDC when the client supports it,
// otherwise the token's own series (its most liquid pool, chosen by Coingecko).
function sourcesFor(cg, mint) {
  const pools = cg.poolMinuteCandles ? REFERENCE_POOLS[mint] ?? [] : [];
  return [
    ...pools.map((pool) => ({ label: `pool ${pool}`, fetch: (opts) => cg.poolMinuteCandles(pool, mint, opts) })),
    { label: "token", fetch: (opts) => cg.tokenMinuteCandles(mint, opts) },
  ];
}

// Fetch enough candles for every token to price every time it traded.
// `needs` is Map<mint, number[] of unix seconds>. Returns Map<mint, candles[]>.
export async function loadCandles(cg, needs, { concurrency = 4 } = {}) {
  const out = new Map();
  const errors = new Map();
  const symbols = new Map();
  const mints = [...needs.keys()];
  let i = 0;
  async function worker() {
    while (i < mints.length) {
      const mint = mints[i++];
      const times = needs.get(mint);
      if (PEGGED_USD.has(mint)) {
        // One flat $1 candle per minute that a swap needs (the minute before, and the minute itself).
        const flat = [];
        for (const t of new Set(times.flatMap((x) => [minuteOf(x) - MINUTE, minuteOf(x)]))) flat.push({ t, o: 1, h: 1, l: 1, c: 1, v: null });
        out.set(mint, flat.sort((a, b) => a.t - b.t));
        continue;
      }
      const newest = Math.max(...times);
      const oldest = Math.min(...times);
      let candles = [];
      let lastErr = null;
      try {
        for (const src of sourcesFor(cg, mint)) {
          candles = [];
          let before = minuteOf(newest) + MINUTE;
          try {
            for (let w = 0; w < MAX_WINDOWS_PER_TOKEN; w++) {
              const { candles: batch, base } = await src.fetch({ beforeSec: before });
              if (base?.symbol && !symbols.has(mint)) symbols.set(mint, base.symbol);
              if (!batch.length) break;
              candles = batch.concat(candles);
              // Need a candle strictly before the oldest swap's minute.
              if (batch[0].t < minuteOf(oldest)) break;
              before = batch[0].t;
            }
          } catch (err) {
            lastErr = err;
            candles = [];
          }
          if (candles.length) break;
        }
        if (!candles.length && lastErr) throw lastErr;
        // de-duplicate by time
        const seen = new Set();
        out.set(
          mint,
          candles.filter((c) => (seen.has(c.t) ? false : seen.add(c.t))).sort((a, b) => a.t - b.t),
        );
      } catch (err) {
        errors.set(mint, err.message);
        out.set(mint, []);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { candles: out, errors, symbols };
}
