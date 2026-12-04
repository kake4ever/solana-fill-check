import express from "express";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadConfig } from "./config.js";
import { createCoingecko, ATTRIBUTION } from "./coingecko.js";
import { createRpc } from "./rpc.js";
import { buildReport, checkSwap } from "./engine.js";
import { ADDRESS_RE, SIGNATURE_RE } from "./known.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export function createApp(config = loadConfig(), deps = {}) {
  const cg = deps.cg ?? createCoingecko(config);
  const rpc = deps.rpc ?? createRpc(config.rpcUrls);
  const app = express();
  app.set("trust proxy", 1);

  const cache = new Map();
  const hits = new Map();
  const fresh = (key) => {
    const hit = cache.get(key);
    return hit && Date.now() - hit.at < config.cacheMinutes * 60000 ? hit : null;
  };
  const cached = async (key, fn) => {
    const hit = fresh(key);
    if (hit) return hit.value;
    const value = await fn();
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  };
  const limited = (req, res) => {
    const hour = Math.floor(Date.now() / 3600000);
    const k = `${req.ip}|${hour}`;
    const n = (hits.get(k) ?? 0) + 1;
    hits.set(k, n);
    if (hits.size > 5000) hits.clear();
    if (n > config.reportsPerHourPerIp) {
      res.status(429).json({ error: `Demo limit: ${config.reportsPerHourPerIp} reports per hour. Run it yourself from the README for more.` });
      return true;
    }
    return false;
  };
  const needKey = (res) => {
    if (config.coingeckoApiKey) return false;
    res.status(503).json({ error: "This server has no Coingecko API key configured." });
    return true;
  };

  app.get("/health", (_req, res) => res.json({ ok: true, coingecko: !!config.coingeckoApiKey }));

  app.get("/api/report/:wallet", async (req, res) => {
    const wallet = req.params.wallet;
    if (!ADDRESS_RE.test(wallet)) return res.status(400).json({ error: "Not a valid Solana address." });
    const days = Math.max(1, Math.min(30, Number(req.query.days ?? 7) || 7));
    const max = Math.max(1, Math.min(config.maxSwaps, Number(req.query.max ?? 40) || 40));
    const key = `r|${wallet}|${days}|${max}`;
    if (needKey(res) || (!fresh(key) && limited(req, res))) return;
    try {
      const report = await cached(key, () => buildReport(wallet, { days, max }, { cg, rpc }));
      res.json(report);
    } catch (err) {
      res.status(502).json({ error: `Could not build the report: ${err.message}`, attribution: ATTRIBUTION });
    }
  });

  app.get("/api/swap/:signature", async (req, res) => {
    const sig = req.params.signature;
    if (!SIGNATURE_RE.test(sig)) return res.status(400).json({ error: "Not a valid transaction signature." });
    if (needKey(res) || (!fresh(`s|${sig}`) && limited(req, res))) return;
    try {
      const out = await cached(`s|${sig}`, () => checkSwap(sig, { cg, rpc }));
      if (!out.found) return res.status(404).json({ error: "Transaction not found on Solana mainnet." });
      res.json(out);
    } catch (err) {
      res.status(502).json({ error: `Could not check the swap: ${err.message}` });
    }
  });

  app.get("/llms.txt", (_req, res) =>
    res.type("text/plain").send(
      [
        "# Solana Fill Check",
        "Execution-quality report for Solana swaps. Read-only; never signs anything.",
        "GET /api/report/{wallet}?days=7&max=40 -> totals, findings, per-DEX and per-size breakdown, worst fills, every swap priced against the market minute before it.",
        "GET /api/swap/{signature} -> one swap priced against the market.",
        `Market data: ${ATTRIBUTION}.`,
      ].join("\n"),
    ),
  );

  app.use(express.static(path.join(here, "..", "public")));
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  createApp(config).listen(config.port, () => console.log(`Solana Fill Check on :${config.port}`));
}
