#!/usr/bin/env node
// PoolScout CLI.
//   node src/cli.mjs radar [--pages N]   one scan of newest Solana pools
//   node src/cli.mjs watch [--minutes N] poll the radar on an interval
//   node src/cli.mjs dd <token-address>  DD memo for one Solana token
//   node src/cli.mjs dd --from-radar N   DD memos for the N newest radar pools
//   node src/cli.mjs serve               web UI + sentinel polling (localhost)
//   node src/cli.mjs sentinel [--once]   watchlist checks + alerts (no web UI)
//   node src/cli.mjs ledger              outcome-ledger track record (stats)
//   node src/cli.mjs ledger --revisit    record due 1h/6h/24h outcomes now
//   node src/cli.mjs ledger --export     write docs/track-record.json summary
//   node src/cli.mjs wallet <address>    balances + PnL report (Analyst)
//   node src/cli.mjs demo [--serve]      zero-key replay of captured real data
//   node src/cli.mjs mcp                 MCP server on stdio (3 tools)
// Snapshots/memos/logs land in data/ (gitignored).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGecko, loadEnv } from "./coingecko.mjs";
import { scanNewPools } from "./radar.mjs";
import { diligenceForToken, renderMemo } from "./diligence.mjs";
import { serve, serveReplay } from "./server.mjs";
import { SentinelStore, isSolanaAddress, runSentinelCheck } from "./sentinel.mjs";
import { Ledger } from "./ledger.mjs";
import { walletReport, renderWalletReport } from "./wallet.mjs";
import { loadReplayFixture, renderReplay } from "./replay.mjs";
import { serveMcp } from "./mcp.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const command = args[0] ?? "radar";
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : Number(args[i + 1]);
};

const fmtUsd = (v) =>
  v === null || v === undefined
    ? "—"
    : v >= 1000
      ? `$${(v / 1000).toFixed(1)}k`
      : `$${v.toFixed(0)}`;

function printScan(scan) {
  console.log(
    `\nPoolScout radar · ${scan.scannedAt} · ${scan.poolCount} newest Solana pools · ${scan.apiCalls} API call(s)`,
  );
  console.log("Data by CoinGecko API\n");
  for (const p of scan.pools.slice(0, 15)) {
    const dot = p.light === "red" ? "🔴" : p.light === "yellow" ? "🟡" : "🟢";
    const age = p.ageMinutes === null ? "?" : `${p.ageMinutes.toFixed(0)}m`;
    console.log(
      `${dot} ${String(p.score).padStart(3)}  ${(p.name ?? "?").padEnd(22)} age ${age.padStart(5)}  ` +
        `liq ${fmtUsd(p.reserveUsd).padStart(7)}  fdv ${fmtUsd(p.fdvUsd).padStart(7)}  ` +
        `vol1h ${fmtUsd(p.volumeH1Usd).padStart(7)}  traders ${p.uniqueTradersH1 ?? "—"}`,
    );
    if (p.signals.length) {
      console.log(`      ${p.signals.map((s) => `+${s.points} ${s.reason}`).join("; ")}`);
    }
  }
  const counts = { red: 0, yellow: 0, green: 0 };
  for (const p of scan.pools) counts[p.light] += 1;
  console.log(`\n🔴 ${counts.red}  🟡 ${counts.yellow}  🟢 ${counts.green}`);
}

function saveScan(scan) {
  const dir = join(root, "data");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `radar-${scan.scannedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(scan, null, 2));
  console.log(`snapshot: ${file}`);
}

async function runOnce(cg) {
  const scan = await scanNewPools(cg, { pages: flag("--pages", 2) });
  printScan(scan);
  saveScan(scan);
  const led = new Ledger(join(root, "data")).recordScan(scan);
  console.log(`ledger: +${led.added} pools at T0 (${led.tracked} tracked for 1h/6h/24h revisits), ${led.total} total`);
  return scan;
}

function saveMemo(dd) {
  const dir = join(root, "data");
  mkdirSync(dir, { recursive: true });
  const stamp = dd.fetchedAt.replace(/[:.]/g, "-");
  const base = join(dir, `dd-${dd.token.symbol ?? "token"}-${stamp}`);
  writeFileSync(`${base}.md`, renderMemo(dd));
  writeFileSync(`${base}.json`, JSON.stringify(dd, null, 2));
  console.log(`memo: ${base}.md`);
}

async function runDiligence(cg) {
  const fromRadar = flag("--from-radar", 0);
  if (fromRadar > 0) {
    const scan = await scanNewPools(cg, { pages: 1 });
    const seen = new Set();
    const targets = [];
    for (const pool of scan.pools) {
      if (!pool.baseToken || seen.has(pool.baseToken)) continue;
      seen.add(pool.baseToken);
      targets.push(pool);
      if (targets.length >= fromRadar) break;
    }
    console.log(`PoolScout diligence · ${targets.length} newest radar pool(s) · Data by CoinGecko API`);
    for (const pool of targets) {
      const dd = await diligenceForToken(cg, pool.baseToken, { pool });
      console.log(`\n${renderMemo(dd)}`);
      saveMemo(dd);
    }
    return;
  }
  const address = args[1];
  if (!address || address.startsWith("--")) {
    console.error("usage: node src/cli.mjs dd <token-address> | dd --from-radar N");
    process.exit(1);
  }
  const dd = await diligenceForToken(cg, address);
  console.log(renderMemo(dd));
  saveMemo(dd);
}

// demo and mcp must work with no key at all; only live commands build a
// CoinGecko client (which throws a clear setup message without one).
if (command === "demo") {
  if (args.includes("--serve")) {
    await serveReplay();
    await new Promise(() => {}); // serve until Ctrl+C; never fall through
  }
  console.log(renderReplay(loadReplayFixture()));
  process.exit(0);
}
if (command === "mcp") {
  await serveMcp();
  process.exit(0);
}

await loadEnv(join(root, ".env"));
const cg = new CoinGecko();

if (command === "wallet") {
  const address = args[1];
  if (!isSolanaAddress(address ?? "")) {
    console.error("usage: node src/cli.mjs wallet <solana-address>");
    process.exit(1);
  }
  console.log(renderWalletReport(await walletReport(cg, address)));
} else if (command === "radar") {
  await runOnce(cg);
} else if (command === "watch") {
  const minutes = flag("--minutes", 5);
  console.log(`PoolScout watching every ${minutes} minute(s). Ctrl+C to stop.`);
  await runOnce(cg);
  setInterval(() => runOnce(cg).catch((e) => console.error(e.message)), minutes * 60000);
} else if (command === "dd") {
  await runDiligence(cg);
} else if (command === "serve") {
  await serve(cg);
} else if (command === "sentinel") {
  const store = new SentinelStore(join(root, "data"));
  if (!store.watchlist().length)
    console.log("Watchlist is empty — add tokens via the web UI (serve) or data/watchlist.json.");
  await runSentinelCheck(cg, store);
  if (!args.includes("--once")) {
    const minutes = flag("--minutes", 5);
    console.log(`Sentinel polling every ${minutes} minute(s). Ctrl+C to stop.`);
    setInterval(
      () => runSentinelCheck(cg, store).catch((e) => console.error(e.message)),
      minutes * 60000);
  }
} else if (command === "ledger") {
  const ledger = new Ledger(join(root, "data"));
  if (args.includes("--revisit")) {
    const r = await ledger.runRevisits(cg);
    console.log(`revisits: ${r.recorded} outcome(s) recorded, ${r.errors} fetch error(s)`);
  }
  const st = ledger.stats();
  console.log(`\nPoolScout track record · Data by CoinGecko API`);
  console.log(`pools recorded at T0: ${st.poolsRecorded} · tracked: ${st.trackedPools} · first T0: ${st.firstT0 ?? "—"}`);
  console.log(`outcomes recorded: ${st.outcomesRecorded} · pending: ${st.outcomesPending} · due now: ${st.outcomesDueNow}`);
  for (const light of ["red", "yellow", "green"]) {
    const b = st.byLight[light];
    const dot = light === "red" ? "🔴" : light === "yellow" ? "🟡" : "🟢";
    for (const h of ["1h", "6h", "24h"]) {
      const x = b.horizons[h];
      console.log(`${dot} ${light} +${h}: n=${x.n} dead=${x.dead} survived=${x.survived} migrated=${x.migrated ?? 0} unknown=${x.unknown}` +
        (x.deathRatePct === null ? " (no decided outcomes yet)" :
          ` death rate ${x.deathRatePct.toFixed(1)}% · survival ${x.survivalRatePct.toFixed(1)}%`));
    }
  }
  console.log(`\n${st.methodology}`);
  if (args.includes("--export")) {
    const dir = join(root, "docs");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "track-record.json");
    writeFileSync(file, JSON.stringify({ ...st, recent: ledger.recent(100) }, null, 2));
    console.log(`exported: ${file}`);
  }
} else {
  console.error(`unknown command: ${command} (use radar | watch | dd | serve | sentinel | ledger | wallet | demo | mcp)`);
  process.exit(1);
}
