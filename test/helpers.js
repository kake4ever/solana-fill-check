export const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
export const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const WSOL = "So11111111111111111111111111111111111111112";

// T0 = 2026-12-04T12:00:00Z
export const T0 = 1796385600;

// Flat candles every minute from t0-120min to t0+60min.
export function flatCandles(price, { from = T0 - 7200, to = T0 + 3600, step = 60, low = 0.995, high = 1.005 } = {}) {
  const out = [];
  for (let t = from; t <= to; t += step) out.push({ t, o: price, h: price * high, l: price * low, c: price, v: 1000 });
  return out;
}

export function fakeCg({ trades = [], candles = {}, failTrades = false } = {}) {
  let calls = 0;
  return {
    async walletTrades() {
      calls++;
      if (failTrades) {
        const e = new Error("Coingecko HTTP 400");
        e.status = 400;
        throw e;
      }
      return trades;
    },
    async tokenMinuteCandles(mint, { beforeSec }) {
      calls++;
      const list = (candles[mint] ?? []).filter((c) => c.t < beforeSec);
      return { candles: list.slice(-1000) };
    },
    callCount: () => calls,
  };
}

export function cgTrade({ sig, time, fromMint, fromAmt, toMint, toAmt, dex = "raydium", pool = "Pool111" }) {
  return {
    id: `solana_${sig}`,
    type: "trade",
    attributes: {
      pool_address: pool,
      pool_dex: dex,
      block_number: 1,
      block_timestamp: new Date(time * 1000).toISOString(),
      tx_hash: sig,
      tx_from_address: WALLET,
      kind: "buy",
      from_token_address: fromMint,
      to_token_address: toMint,
      from_token_amount: String(fromAmt),
      to_token_amount: String(toAmt),
      price_from_in_usd: "1",
      price_to_in_usd: "1",
      volume_in_usd: "100",
      is_anomalous: false,
    },
  };
}

// jsonParsed transaction where WALLET swaps SOL for USDC.
export function solToUsdcTx({ solSpent = 1, usdcGot = 59.4, fee = 10000, time = T0 } = {}) {
  const lamports = Math.round(solSpent * 1e9);
  return {
    blockTime: time,
    slot: 1,
    transaction: {
      message: {
        accountKeys: [{ pubkey: WALLET, signer: true }, { pubkey: "Pool111", signer: false }],
        instructions: [{ programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" }],
      },
    },
    meta: {
      err: null,
      fee,
      preBalances: [5e9, 0],
      postBalances: [5e9 - lamports - fee, 0],
      preTokenBalances: [{ accountIndex: 2, mint: USDC, owner: WALLET, uiTokenAmount: { uiAmountString: "10", decimals: 6 } }],
      postTokenBalances: [{ accountIndex: 2, mint: USDC, owner: WALLET, uiTokenAmount: { uiAmountString: String(10 + usdcGot), decimals: 6 } }],
      innerInstructions: [{ instructions: [{ programId: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8" }] }],
    },
  };
}
