// A few well-known Solana mints and programs, for readable labels only.

export const WSOL = "So11111111111111111111111111111111111111112";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

// SOL trades every second, but Coingecko's token-level minute series for them can be
// sparse. Price SOL from a deep SOL/USDC pool instead (Orca Whirlpool, then Raydium CLMM).
export const REFERENCE_POOLS = {
  [WSOL]: ["Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv"],
};

// USDC and USDT are valued at $1.00. Pricing them through a SOL pair adds ±0.3% of noise,
// larger than the costs being measured.
export const PEGGED_USD = new Set([USDC, USDT]);

export const SYMBOLS = { [WSOL]: "SOL", [USDC]: "USDC", [USDT]: "USDT" };

export const DEX_PROGRAMS = {
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: "Jupiter",
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "Raydium AMM",
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: "Raydium CLMM",
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: "Raydium CPMM",
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "Orca Whirlpool",
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: "Meteora DLMM",
  "Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB": "Meteora AMM",
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "Pump.fun",
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: "PumpSwap",
};

const B58 = "[1-9A-HJ-NP-Za-km-z]";
export const ADDRESS_RE = new RegExp(`^${B58}{32,44}$`);
export const SIGNATURE_RE = new RegExp(`^${B58}{64,90}$`);

export function symbolOf(mint, fallback) {
  return SYMBOLS[mint] ?? fallback ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

// Coingecko pool_dex ids to readable names.
const DEX_NAMES = {
  pumpswap: "PumpSwap", "pump-fun": "Pump.fun", raydium: "Raydium", "raydium-clmm": "Raydium CLMM", "raydium-cp": "Raydium CPMM",
  "raydium-launchlab": "Raydium LaunchLab", orca: "Orca", meteora: "Meteora", "meteora-dlmm": "Meteora DLMM", "meteora-damm-v2": "Meteora DAMM v2",
  "meteora-dbc": "Meteora DBC", lifinity: "Lifinity", phoenix: "Phoenix", "solfi": "SolFi", "byreal": "Byreal",
};
export function dexName(id) {
  if (!id) return null;
  return DEX_NAMES[id] ?? id.split(/[-_]/).map((w) => (w.length <= 4 && /\d/.test(w) ? w : w[0].toUpperCase() + w.slice(1))).join(" ");
}
