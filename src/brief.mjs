// PoolScout — daily brief (Day 3).
// Summarizes the latest radar scan + sentinel activity into one page:
// how many pools launched, how the risk board splits, the reddest and
// calmest pools, and what the sentinel flagged. Every figure comes from
// the scan snapshot / alert log passed in — nothing is invented here.

export function buildBrief({ scan, alerts = [], runs = [], watchlist = [] }) {
  const pools = scan?.pools ?? [];
  const counts = { red: 0, yellow: 0, green: 0 };
  for (const p of pools) counts[p.light] += 1;
  const byScore = [...pools].sort((a, b) => b.score - a.score);
  const briefPool = (p) => ({
    name: p.name, poolAddress: p.poolAddress, baseToken: p.baseToken,
    score: p.score, light: p.light, ageMinutes: p.ageMinutes,
    reserveUsd: p.reserveUsd, fdvUsd: p.fdvUsd,
    uniqueTradersH1: p.uniqueTradersH1,
    topSignal: p.signals?.[0] ? `+${p.signals[0].points} ${p.signals[0].reason}` : null,
  });
  const today = new Date().toISOString().slice(0, 10);
  const todaysAlerts = alerts.filter((a) => a.at?.startsWith(today));
  return {
    generatedAt: new Date().toISOString(),
    scanAt: scan?.scannedAt ?? null,
    headline: pools.length
      ? `${pools.length} newest Solana pools scanned: 🔴 ${counts.red} stay-away, ` +
        `🟡 ${counts.yellow} eyes-open, 🟢 ${counts.green} no structural red flags.`
      : "No radar scan yet — run a scan first.",
    counts,
    reddest: byScore.slice(0, 5).map(briefPool),
    calmest: byScore.slice(-5).reverse().map(briefPool),
    sentinel: {
      watching: watchlist.length,
      alertsToday: todaysAlerts.length,
      latestAlerts: alerts.slice(0, 10),
      lastRun: runs[0] ?? null,
      totalRunsRecorded: runs.length,
    },
    attribution: "Data by CoinGecko API",
    disclaimer:
      "PoolScout is a risk-screening agent, not financial advice. " +
      "Green means no structural red flags in the cited data — new Solana pools can still go to zero.",
  };
}
