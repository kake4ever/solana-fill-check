# Solana Fill Check

**How much did your Solana swaps really cost?** Fill Check takes a wallet, finds its swaps, and prices every fill against the market in the minute before it, using Coingecko onchain data. It totals the hidden cost of price impact, slippage and DEX fees, shows which DEXes and trade sizes cost the most, and separates the part that never reached the pool: fees taken on the way by trading bots, apps and tips.

It is read-only: it never connects a wallet or signs anything.

Built for the Coingecko API × Superteam **Long Tail** hackathon (Trading & Financial Markets track). All code in this repository was written during the hackathon, starting 4 Dec 2026.

- Live demo: https://solana-fill-check.onrender.com (free hosting: the first load after a quiet spell takes ~30 seconds)
- Demo video: https://youtu.be/ofpzFh7htpc (2:19)

![A memecoin trader's last 7 days: 4.69% lost to execution, $17.67 of it taken outside the pool](docs/screenshot-report.png)

## What it answers

| Question | Where |
|---|---|
| How much did this wallet lose to execution, in dollars and as a % of volume? | Summary cards and the first finding |
| How much of that was taken outside the pool, by a trading bot, app fee or tip? | "Outside the pool" card |
| Which DEX gave the worst fills? Do small trades cost more? | By DEX and By trade size tables |
| Which swaps were the worst, and were they outside the market's range for that minute? | Every swap table, sorted findings |
| How bad was this one swap? | Single-swap check by transaction signature |

## How the numbers are worked out

For each swap:

- **Market price** of each token = close of the last Coingecko 1-minute candle *before* the swap's minute (so the swap itself can't move its own reference), from the token's most liquid pool. SOL is priced from the deep Orca SOL/USDC pool; USDC and USDT are valued at $1.00 (pricing them through a SOL pair adds more noise than the costs being measured).
- **What the wallet gave and got** comes from its own balance changes in the transaction on Solana. Token-account rent is added back, since it is a refundable deposit, not a cost.
- **Value given** = amount sold × market price of the sold token. **Value received** = amount bought × market price of the bought token.
- **Execution cost** = value given − value received. As a share: cost ÷ value given (shown as %). A negative cost means the wallet filled better than the market a minute before, as market makers and arbitrage bots often do.
- **Outside the pool:** Coingecko's wallet trade shows the amounts at the pool. Where the wallet gave more or got less than that, the gap was taken on the way (trading-bot fee, app fee, tip) and is reported on its own.
- **Range check:** the price the pool gave for the bought token is compared with that minute's Coingecko high/low. A fill more than 1% past the range is flagged.
- **Confidence:** high when the reference candle is at most 2 minutes old, medium up to 15 minutes. Older references are shown but left out of the totals, so thin tokens can't distort the result.
- **Network fees** are read from the transaction on Solana and priced with SOL's minute candle, reported separately from execution cost.

Nothing is invented when data is missing: a swap with no Coingecko price is listed with the reason and not counted.

## How Coingecko API is used

Coingecko data is the market reference for every number in the report.

| Coingecko endpoint | Used for |
|---|---|
| `/onchain/networks/solana/wallets/{address}/trades` | The wallet's swaps: pool, DEX, tokens, pool-level amounts, time and transaction hash. Coingecko's anomaly flag is honoured (flagged trades are dropped). |
| `/onchain/networks/solana/tokens/{address}/ohlcv/minute` | 1-minute USD candles for each token in each swap (paged back with `before_timestamp`), giving the market price before each fill and the minute's high/low for the range check. Also gives each token's symbol. |
| `/onchain/networks/solana/pools/{pool}/ohlcv/minute?token=` | 1-minute SOL price from the Orca SOL/USDC pool, for swaps against SOL and for network fees. |

Every screen, API response and Markdown report carries "Data by Coingecko API".

## How Solana is used

- **What the wallet really gave and got:** every swap is looked up on Solana mainnet over JSON-RPC (`getTransaction`, parsed). The wallet's own SOL and token balance changes, with rent added back, are the amounts priced, and the network fee it paid is read from the same transaction. The route (e.g. Jupiter → PumpSwap) comes from the programs in the transaction.
- **Fallback swap source:** if Coingecko returns no wallet trades, swaps are read straight from the chain (`getSignaturesForAddress` + `getTransaction`), using the wallet's token balance changes and the DEX programs in the transaction (Jupiter, Raydium, Orca, Meteora, Pump.fun, PumpSwap).
- **Single-swap check:** any transaction signature can be checked on its own; the fee payer's balance changes give the swap.

A list of RPC URLs falls back node by node when a public node refuses a method.

## Screenshots

| | |
|---|---|
| ![Every swap: cost, the part taken outside the pool, range check](docs/screenshot-swaps.png) | ![One swap by signature: the pool filled at market, 1.44% was taken on the way](docs/screenshot-swap-check.png) |

## Run it

Requires Node 20+ and a Coingecko key on the Analyst plan or higher (wallet trades and minute OHLCV need it).

```bash
npm ci
npm test                 # 20 offline tests with fake Coingecko and fake RPC
cp .env.example .env     # add COINGECKO_API_KEY
npm start                # open http://localhost:4022
```

From the command line, as Markdown:

```bash
node --env-file=.env scripts/fill-report.js <wallet address> 7
```

### API

| Route | Returns |
|---|---|
| `GET /api/report/{wallet}?days=7&max=40` | totals, findings, by-DEX and by-size breakdowns, worst fills and every priced swap (days 1–30) |
| `GET /api/swap/{signature}` | one swap priced against the market minute before it |
| `GET /llms.txt` | the API described for AI agents |

The public demo is rate-limited and caches reports for 10 minutes. See `.env.example` for all settings. Never commit `.env`.

## Layout

```
src/engine.js      builds a report: Coingecko wallet trades (or RPC fallback), on-chain fees, pricing
src/coingecko.js   Coingecko onchain client (wallet trades, minute OHLCV)
src/reference.js   market price before a swap from minute candles
src/report.js      cost per swap, totals, breakdowns, findings
src/swaps.js       swap parsing from Solana transactions
src/rpc.js         read-only Solana JSON-RPC client with fallback
src/server.js      Express API and demo page
src/markdown.js    Markdown report
public/index.html  demo page
test/              node:test suite
```

Built with AI coding assistance during the hackathon.

Not financial advice. Market prices come from one pool per token; a swap routed through other pools may see a different market.
