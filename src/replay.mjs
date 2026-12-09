// PoolScout — zero-key replay mode.
//
// Judges may not have a CoinGecko key handy, and a demo that dies on a
// missing .env scores zero on Execution. `node src/cli.mjs demo` replays a
// bundled snapshot of REAL data captured from the live agent (radar scan,
// DD memos, wallet report, track-record stats) with the capture timestamps
// printed on every screen. It is clearly labeled REPLAY — never presented
// as live — and needs no key, no network, no install step.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderMemo } from "./diligence.mjs";
import { renderWalletReport } from "./wallet.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURE_PATH = join(root, "fixtures", "demo-replay.json");

export function loadReplayFixture(path = FIXTURE_PATH) {
  const fixture = JSON.parse(readFileSync(path, "utf8"));
  if (!fixture.capturedAt || !fixture.scan || !Array.isArray(fixture.memos))
    throw new Error(`replay fixture ${path} is malformed`);
  return fixture;
}

const dot = (light) => (light === "red" ? "🔴" : light === "yellow" ? "🟡" : "🟢");
const fmtUsd = (v) =>
  v === null || v === undefined ? "—"
    : v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Number(v).toFixed(0)}`;

export function renderReplay(fixture) {
  const lines = [
    "╔══════════════════════════════════════════════════════════════╗",
    `║  PoolScout REPLAY — captured ${fixture.capturedAt}`.padEnd(63) + "║",
    "║  Zero-key demo: no API key, no network. Not live data.       ║",
    "║  Data by CoinGecko API (captured from the live agent).       ║",
    "╚══════════════════════════════════════════════════════════════╝",
    "",
    `── 1/4 Radar replay · scanned ${fixture.scan.scannedAt} · ` +
      `${fixture.scan.poolCount} newest Solana pools ──`,
  ];
  for (const p of fixture.scan.pools.slice(0, 12)) {
    lines.push(
      `${dot(p.light)} ${String(p.score).padStart(3)}  ${(p.name ?? "?").padEnd(22)} ` +
        `liq ${fmtUsd(p.reserveUsd).padStart(7)}  fdv ${fmtUsd(p.fdvUsd).padStart(7)}  ` +
        `vol1h ${fmtUsd(p.volumeH1Usd).padStart(7)}  traders ${p.uniqueTradersH1 ?? "—"}`);
    if (p.signals?.length)
      lines.push(`      ${p.signals.map((s) => `+${s.points} ${s.reason}`).join("; ")}`);
  }
  const counts = { red: 0, yellow: 0, green: 0 };
  for (const p of fixture.scan.pools) counts[p.light] += 1;
  lines.push(`🔴 ${counts.red}  🟡 ${counts.yellow}  🟢 ${counts.green}`, "");

  lines.push("── 2/4 Due-diligence memo replay (every finding cited) ──", "");
  for (const memo of fixture.memos) lines.push(renderMemo(memo), "");

  if (fixture.wallet) {
    lines.push("── 3/4 Wallet report replay (balances + PnL, Analyst endpoints) ──",
      "", renderWalletReport(fixture.wallet), "");
  }

  const t = fixture.trackRecord;
  lines.push("── 4/4 Track record replay (outcome ledger at capture time) ──", "");
  if (t) {
    lines.push(
      `${t.poolsRecorded} pools recorded at T0 since ${t.firstT0 ?? "—"} · ` +
        `${t.trackedPools} tracked · ${t.outcomesRecorded} outcomes recorded · ` +
        `${t.outcomesPending} pending`);
    for (const light of ["red", "yellow", "green"]) {
      const b = t.byLight[light];
      for (const h of ["1h", "6h", "24h"]) {
        const x = b.horizons[h];
        lines.push(
          `${dot(light)} ${light} +${h}: n=${x.n} dead=${x.dead} survived=${x.survived}` +
            ` unknown=${x.unknown}` +
            (x.deathRatePct === null ? " (no decided outcomes yet)"
              : ` death rate ${x.deathRatePct.toFixed(1)}%`));
      }
    }
    lines.push("", t.methodology ?? "");
  }
  lines.push(
    "",
    "Replay ends. For live data: cp .env.example .env (add your CoinGecko",
    "key), then `node src/cli.mjs serve` — or `node src/cli.mjs demo --serve`",
    "to browse this same replay in the web UI, still zero-key.",
  );
  return lines.join("\n");
}
