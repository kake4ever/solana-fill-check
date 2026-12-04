#!/usr/bin/env node
// CLI: print a wallet's execution-quality report as Markdown.
//   COINGECKO_API_KEY=... node scripts/fill-report.js <wallet> [days]
import { loadConfig } from "../src/config.js";
import { createCoingecko } from "../src/coingecko.js";
import { createRpc } from "../src/rpc.js";
import { buildReport } from "../src/engine.js";
import { toMarkdown } from "../src/markdown.js";

const [wallet, days = "7"] = process.argv.slice(2);
if (!wallet) {
  console.error("Usage: node scripts/fill-report.js <wallet> [days]");
  process.exit(2);
}
const config = loadConfig();
const report = await buildReport(wallet, { days: Number(days), max: config.maxSwaps }, {
  cg: createCoingecko(config),
  rpc: createRpc(config.rpcUrls),
});
console.log(toMarkdown(report));
