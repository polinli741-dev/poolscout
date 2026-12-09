// PoolScout — build the static GitHub Pages replay site into docs/.
//
// GitHub Pages serves docs/ from main. The page is the exact same UI as
// public/index.html, except its api() layer answers from the bundled
// demo-replay.json fixture instead of a local server — zero key, zero
// backend, clearly labeled REPLAY with the capture timestamp.
// Re-run after refreshing fixtures/demo-replay.json:  node scripts/build-pages.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBrief } from "../src/brief.mjs";
import { loadReplayFixture } from "../src/replay.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = loadReplayFixture();
// Precompute the brief exactly as the replay server does, so the static
// page needs no server-side logic at all.
const siteFixture = {
  ...fixture,
  brief: buildBrief({ scan: fixture.scan, alerts: [], runs: [], watchlist: [] }),
};

let html = readFileSync(join(root, "public", "index.html"), "utf8");

const patch = (from, to) => {
  if (!html.includes(from)) throw new Error(`build-pages: pattern not found: ${from.slice(0, 80)}…`);
  html = html.replace(from, to);
};

// 1. Static api(): same routes the replay server answers, from the fixture.
patch(`async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || ("HTTP " + res.status));
  return body;
}`,
`// Static REPLAY build (GitHub Pages): no server, no key. Every route is
// answered from demo-replay.json — real data captured from the live agent.
let fixturePromise = null;
const loadFixture = () => fixturePromise ??= fetch("demo-replay.json").then((r) => {
  if (!r.ok) throw new Error("demo-replay.json HTTP " + r.status);
  return r.json();
});
async function api(path, options) {
  const fx = await loadFixture();
  const url = new URL(path, "http://static.invalid");
  const cap = { replay: true, capturedAt: fx.capturedAt };
  if (url.pathname === "/api/meta")
    return { mode: "replay", capturedAt: fx.capturedAt, attribution: "Data by CoinGecko API" };
  if (url.pathname === "/api/radar") return { ...fx.scan, ...cap };
  if (url.pathname === "/api/dd") {
    const address = url.searchParams.get("address") ?? "";
    const memo = fx.memos.find((m) => m.address === address) ?? fx.memos[0];
    return { ...memo, ...cap };
  }
  if (url.pathname === "/api/brief") return { ...fx.brief, ...cap };
  if (url.pathname === "/api/track-record")
    return { ...fx.trackRecord, recent: fx.trackRecent ?? [], ...cap };
  if (url.pathname === "/api/sentinel" || url.pathname === "/api/watchlist")
    return { watchlist: [], state: {}, alerts: [], runs: [], ...cap,
             attribution: "Data by CoinGecko API" };
  if (url.pathname === "/api/wallet/report")
    return { ...fx.wallet, ...cap,
             note: "REPLAY of a captured sample wallet — run live mode with " +
                   "your own CoinGecko key for real balances/PnL." };
  return { ...cap, note: "Static REPLAY is read-only; live actions need " +
                         "the local server + API key (see README)." };
}`);

// 2. Phantom connect needs the live server for holdings import — say so.
patch(`$("phantomBtn").onclick = async () => {
  const provider = window.solana;`,
`$("phantomBtn").onclick = async () => {
  alert("This is the static REPLAY demo. Phantom read-only connect + holdings " +
        "import run in live mode: clone the repo, add your CoinGecko key, " +
        "node src/cli.mjs serve. The Wallet tab here replays a sample wallet.");
  return;
  const provider = window.solana;`);

// 3. Watchlist writes are live-only; don't pretend they persisted.
patch(`    $("ddWatch").onclick = async () => {
      const r = await post("/api/watchlist", { address: dd.address, label: dd.token.symbol });
      $("ddWatch").textContent = r.added ? "👁 Watching — see Sentinel tab" : "Already on watchlist";
    };`,
`    $("ddWatch").onclick = () => {
      $("ddWatch").textContent = "👁 Sentinel watchlist runs in live mode (see README)";
    };`);

// 4. Title says what this page is.
patch(`<title>PoolScout — Solana New-Pool Due Diligence & Holdings Sentinel</title>`,
`<title>PoolScout REPLAY demo — Solana New-Pool Due Diligence & Holdings Sentinel</title>`);

mkdirSync(join(root, "docs"), { recursive: true });
writeFileSync(join(root, "docs", "index.html"), html);
writeFileSync(join(root, "docs", "demo-replay.json"),
  JSON.stringify(siteFixture, null, 2) + "\n");
writeFileSync(join(root, "docs", ".nojekyll"), "");
console.log(`docs/ built: index.html ${html.length} B, demo-replay.json ` +
  `${JSON.stringify(siteFixture).length} B, capturedAt ${fixture.capturedAt}`);
