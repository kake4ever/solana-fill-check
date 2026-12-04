// Settings come from environment variables. Nothing here signs or moves funds:
// the app only reads public data (Coingecko API and Solana RPC).

export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT ?? 4022),
    coingeckoApiKey: env.COINGECKO_API_KEY ?? "",
    coingeckoPlan: env.COINGECKO_PLAN ?? "pro",
    rpcUrls: (env.SOLANA_RPC_URLS ?? env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    reportsPerHourPerIp: Number(env.REPORTS_PER_HOUR_PER_IP ?? 20),
    cacheMinutes: Number(env.CACHE_MINUTES ?? 10),
    maxSwaps: Number(env.MAX_SWAPS ?? 60),
  };
}
