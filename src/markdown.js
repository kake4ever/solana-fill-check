// Plain Markdown rendering of a report, for the CLI and for pasting into a journal.

const usd = (v) => (v === null || v === undefined ? "–" : `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const bps = (v) => (v === null || v === undefined ? "–" : `${v.toFixed(0)} bps`);

export function toMarkdown(r) {
  const t = r.totals;
  const lines = [
    `# Fill Check: ${r.wallet}`,
    `Last ${r.windowDays} days · swaps from ${r.swapSource} · ${r.attribution}`,
    "",
    `- Swaps found: ${t.swapsFound} (priced ${t.swapsPriced}, counted ${t.swapsCounted})`,
    `- Volume: ${usd(t.volumeUsd)}`,
    `- Execution cost: ${usd(t.executionCostUsd)} (${bps(t.executionCostBps)}, median ${bps(t.medianCostBps)})`,
    `- Network fees: ${usd(t.networkFeesUsd)}`,
    "",
    "## Findings",
    ...r.findings.map((f) => `- ${f}`),
    "",
    "## By DEX",
    "| DEX | Swaps | Volume | Cost | Cost bps |",
    "|---|---|---|---|---|",
    ...r.byDex.map((d) => `| ${d.key} | ${d.swaps} | ${usd(d.volumeUsd)} | ${usd(d.costUsd)} | ${bps(d.costBps)} |`),
    "",
    "## Worst fills",
    "| Time (UTC) | Swap | Given | Cost | bps | Tx |",
    "|---|---|---|---|---|---|",
    ...r.worst.map(
      (s) =>
        `| ${new Date(s.time * 1000).toISOString().slice(0, 16).replace("T", " ")} | ${s.sold.symbol} → ${s.bought.symbol} | ${usd(s.valueGivenUsd)} | ${usd(s.costUsd)} | ${bps(s.costBps)} | ${s.signature?.slice(0, 8)}… |`,
    ),
    "",
    `_${r.method}_`,
  ];
  return lines.join("\n");
}
