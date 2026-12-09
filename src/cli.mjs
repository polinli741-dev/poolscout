#!/usr/bin/env node
// PoolScout CLI.
//   node src/cli.mjs radar [--pages N]   one scan of newest Solana pools
//   node src/cli.mjs watch [--minutes N] poll the radar on an interval
// Snapshots land in data/radar-<timestamp>.json (gitignored).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGecko, loadEnv } from "./coingecko.mjs";
import { scanNewPools } from "./radar.mjs";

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
  return scan;
}

await loadEnv(join(root, ".env"));
const cg = new CoinGecko();

if (command === "radar") {
  await runOnce(cg);
} else if (command === "watch") {
  const minutes = flag("--minutes", 5);
  console.log(`PoolScout watching every ${minutes} minute(s). Ctrl+C to stop.`);
  await runOnce(cg);
  setInterval(() => runOnce(cg).catch((e) => console.error(e.message)), minutes * 60000);
} else {
  console.error(`unknown command: ${command} (use radar | watch)`);
  process.exit(1);
}
