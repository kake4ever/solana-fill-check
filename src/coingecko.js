// Coingecko API client. Coingecko data is the market reference for every fill:
// - wallet trades: which swaps a Solana wallet made (pool, DEX, amounts, time)
// - token OHLCV (minute): the market price of each token just before each swap
// Every screen and response that shows this data carries the attribution below.

import { dexName } from "./known.js";

export const ATTRIBUTION = "Data by Coingecko API";

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function createCoingecko(config, fetchImpl = globalThis.fetch) {
  const pro = config.coingeckoPlan !== "demo";
  const base = pro ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
  const header = pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
  let calls = 0;

  async function get(path) {
    if (!config.coingeckoApiKey) throw new Error("COINGECKO_API_KEY is not set");
    calls++;
    const res = await fetchImpl(`${base}${path}`, {
      headers: { [header]: config.coingeckoApiKey, accept: "application/json" },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      const err = new Error(`Coingecko HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  // Swaps a wallet made on Solana, newest first. `fromSec`/`toSec` window is at most 30 days.
  async function walletTrades(wallet, { fromSec, toSec, max = 100 } = {}) {
    const out = [];
    let cursor = null;
    do {
      const q = new URLSearchParams({ per_page: String(Math.min(300, max)) });
      if (fromSec && toSec) {
        q.set("from", String(fromSec));
        q.set("to", String(toSec));
      }
      if (cursor) q.set("cursor", cursor);
      const body = await get(`/onchain/networks/solana/wallets/${encodeURIComponent(wallet)}/trades?${q}`);
      for (const row of body?.data ?? []) out.push(normalizeWalletTrade(row));
      cursor = body?.meta?.next_cursor ?? null;
    } while (cursor && out.length < max);
    return out.slice(0, max);
  }

  // Minute candles for a token (from its most liquid pool), in USD, newest first as returned.
  async function tokenMinuteCandles(mint, { beforeSec, limit = 1000 } = {}) {
    const q = new URLSearchParams({ aggregate: "1", limit: String(limit), currency: "usd" });
    if (beforeSec) q.set("before_timestamp", String(beforeSec));
    const body = await get(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/ohlcv/minute?${q}`);
    const list = body?.data?.attributes?.ohlcv_list ?? [];
    return {
      candles: list
        .map((r) => ({ t: Number(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) }))
        .filter((c) => Number.isFinite(c.t) && c.c !== null)
        .sort((a, b) => a.t - b.t),
      base: body?.meta?.base ?? null,
    };
  }

  // Minute candles for one side of a specific pool, priced in USD.
  async function poolMinuteCandles(pool, tokenAddress, { beforeSec, limit = 1000 } = {}) {
    const q = new URLSearchParams({ aggregate: "1", limit: String(limit), currency: "usd", token: tokenAddress });
    if (beforeSec) q.set("before_timestamp", String(beforeSec));
    const body = await get(`/onchain/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/minute?${q}`);
    const list = body?.data?.attributes?.ohlcv_list ?? [];
    const meta = body?.meta ?? {};
    const side = meta.base?.address === tokenAddress ? meta.base : meta.quote?.address === tokenAddress ? meta.quote : null;
    return {
      candles: list
        .map((r) => ({ t: Number(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) }))
        .filter((c) => Number.isFinite(c.t) && c.c !== null)
        .sort((a, b) => a.t - b.t),
      base: side,
    };
  }

  return { walletTrades, tokenMinuteCandles, poolMinuteCandles, callCount: () => calls };
}

// Coingecko trade: the trader gives `from_token` and receives `to_token`.
export function normalizeWalletTrade(row) {
  const a = row?.attributes ?? {};
  const time = a.block_timestamp ? Math.floor(Date.parse(a.block_timestamp) / 1000) : null;
  const soldAmount = num(a.from_token_amount);
  const boughtAmount = num(a.to_token_amount);
  return {
    source: "coingecko",
    signature: a.tx_hash ?? null,
    time,
    pool: a.pool_address ?? null,
    dex: dexName(a.pool_dex),
    kind: a.kind ?? null,
    signer: a.tx_from_address ?? null,
    sold: { mint: a.from_token_address, amount: soldAmount },
    bought: { mint: a.to_token_address, amount: boughtAmount },
    // Coingecko's own USD prices at the trade, kept for a cross-check.
    cgFillUsd: {
      soldPrice: num(a.price_from_in_usd),
      boughtPrice: num(a.price_to_in_usd),
      volume: num(a.volume_in_usd),
    },
    anomalous: a.is_anomalous === true,
  };
}
