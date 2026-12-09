// PoolScout — local web server (Day 3).
// Zero-dependency Node http server. The CoinGecko API key stays server-side
// (loaded from .env); the browser only talks to /api/* on localhost and
// never sees the key. Phantom connect happens in the page (read-only
// address); holdings import is a public Solana RPC read done here.

import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { scanNewPools } from "./radar.mjs";
import { Ledger } from "./ledger.mjs";
import { diligenceForToken } from "./diligence.mjs";
import { buildBrief } from "./brief.mjs";
import {
  SentinelStore, fetchWalletHoldings, isSolanaAddress, runSentinelCheck,
} from "./sentinel.mjs";
import { walletReport } from "./wallet.mjs";
import { loadReplayFixture } from "./replay.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "public");
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css",
  ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml" };

// replay: a loadReplayFixture() snapshot, or null for live mode. In replay
// mode every /api/* route answers from the fixture (zero key, zero network)
// and says so — the UI shows a REPLAY banner with the capture timestamp.
export function createPoolScoutServer(cg, { dataDir = join(root, "data"), replay = null } = {}) {
  const store = new SentinelStore(dataDir);
  const ledger = new Ledger(dataDir);
  let scanCache = null; // {at, scan}
  const SCAN_TTL_MS = 60_000;

  async function getScan(pages = 2, force = false) {
    if (!force && scanCache && Date.now() - scanCache.at < SCAN_TTL_MS)
      return scanCache.scan;
    const scan = await scanNewPools(cg, { pages });
    scanCache = { at: Date.now(), scan };
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(dataDir, `radar-${scan.scannedAt.replace(/[:.]/g, "-")}.json`),
      JSON.stringify(scan, null, 2));
    ledger.recordScan(scan); // T0 outcome-ledger entry for every scan
    return scan;
  }

  const sendJson = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64 * 1024) throw new Error("request body too large");
      chunks.push(chunk);
    }
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
      // --- API (key stays on this side of the wire) ---
      if (url.pathname === "/api/meta") {
        return sendJson(res, 200, replay
          ? { mode: "replay", capturedAt: replay.capturedAt,
              attribution: "Data by CoinGecko API" }
          : { mode: "live", attribution: "Data by CoinGecko API" });
      }
      if (replay && url.pathname.startsWith("/api/")) {
        if (url.pathname === "/api/radar")
          return sendJson(res, 200, { ...replay.scan, replay: true,
            capturedAt: replay.capturedAt });
        if (url.pathname === "/api/dd") {
          const address = url.searchParams.get("address") ?? "";
          const memo = replay.memos.find((m) => m.address === address)
            ?? replay.memos[0];
          return sendJson(res, 200, { ...memo, replay: true,
            capturedAt: replay.capturedAt });
        }
        if (url.pathname === "/api/track-record")
          return sendJson(res, 200, { ...replay.trackRecord,
            recent: replay.trackRecent ?? [], replay: true,
            capturedAt: replay.capturedAt });
        if (url.pathname === "/api/brief")
          return sendJson(res, 200, { ...buildBrief({
            scan: replay.scan, alerts: [], runs: [], watchlist: [] }),
            replay: true, capturedAt: replay.capturedAt });
        if (url.pathname === "/api/wallet/report" && req.method === "POST") {
          await readBody(req).catch(() => ({}));
          return sendJson(res, 200, { ...replay.wallet, replay: true,
            capturedAt: replay.capturedAt,
            note: "REPLAY of a captured sample wallet — connect Phantom in " +
              "live mode for your own balances/PnL." });
        }
        if (url.pathname === "/api/sentinel" || url.pathname === "/api/watchlist")
          return sendJson(res, 200, { watchlist: [], state: {}, alerts: [],
            runs: [], replay: true, capturedAt: replay.capturedAt,
            attribution: "Data by CoinGecko API" });
        return sendJson(res, 200, { replay: true,
          capturedAt: replay.capturedAt,
          note: "Replay mode is read-only; live actions need an API key." });
      }
      if (url.pathname === "/api/radar") {
        const pages = Math.min(5, Math.max(1, Number(url.searchParams.get("pages") ?? 2)));
        return sendJson(res, 200, await getScan(pages, url.searchParams.has("fresh")));
      }
      if (url.pathname === "/api/dd") {
        const address = url.searchParams.get("address") ?? "";
        if (!isSolanaAddress(address))
          return sendJson(res, 400, { error: "address must be a Solana base58 address" });
        const poolAddress = url.searchParams.get("pool");
        const pool = poolAddress
          ? (scanCache?.scan.pools.find((p) => p.poolAddress === poolAddress) ?? null)
          : null;
        return sendJson(res, 200, await diligenceForToken(cg, address, { pool }));
      }
      if (url.pathname === "/api/track-record") {
        return sendJson(res, 200, { ...ledger.stats(), recent: ledger.recent(50) });
      }
      if (url.pathname === "/api/brief") {
        const scan = await getScan(2);
        return sendJson(res, 200, buildBrief({
          scan, alerts: store.recentAlerts(50),
          runs: store.recentRuns(100), watchlist: store.watchlist(),
        }));
      }
      if (url.pathname === "/api/watchlist" && req.method === "GET") {
        return sendJson(res, 200, {
          watchlist: store.watchlist(), state: store.state(),
          attribution: "Data by CoinGecko API",
        });
      }
      if (url.pathname === "/api/watchlist" && req.method === "POST") {
        const { address, label, source } = await readBody(req);
        if (!isSolanaAddress(address))
          return sendJson(res, 400, { error: "address must be a Solana base58 address" });
        const { added, list } = store.addWatch({
          address, label: String(label ?? "").slice(0, 64) || null,
          source: source === "phantom" ? "phantom" : "manual",
        });
        return sendJson(res, 200, { added, watchlist: list });
      }
      if (url.pathname === "/api/watchlist/remove" && req.method === "POST") {
        const { address } = await readBody(req);
        return sendJson(res, 200, { watchlist: store.removeWatch(address) });
      }
      if (url.pathname === "/api/sentinel" && req.method === "GET") {
        return sendJson(res, 200, {
          watchlist: store.watchlist(), state: store.state(),
          alerts: store.recentAlerts(50), runs: store.recentRuns(20),
          attribution: "Data by CoinGecko API",
        });
      }
      if (url.pathname === "/api/sentinel/check" && req.method === "POST") {
        return sendJson(res, 200, await runSentinelCheck(cg, store));
      }
      if (url.pathname === "/api/wallet/import" && req.method === "POST") {
        const { address } = await readBody(req);
        if (!isSolanaAddress(address))
          return sendJson(res, 400, { error: "wallet address must be a Solana base58 address" });
        const holdings = await fetchWalletHoldings(address);
        let added = 0;
        for (const h of holdings) {
          if (store.addWatch({ address: h.mint, label: null, source: "phantom" }).added)
            added += 1;
        }
        return sendJson(res, 200, {
          wallet: address, holdings, addedToWatchlist: added,
          watchlist: store.watchlist(),
          note: "Read-only import via public Solana RPC. No signing, no transactions.",
        });
      }
      if (url.pathname === "/api/wallet/report" && req.method === "POST") {
        const { address } = await readBody(req);
        if (!isSolanaAddress(address))
          return sendJson(res, 400, { error: "wallet address must be a Solana base58 address" });
        // Analyst-exclusive balances + PnL, proxied server-side so the
        // key never reaches the browser.
        return sendJson(res, 200, await walletReport(cg, address));
      }
      if (url.pathname.startsWith("/api/"))
        return sendJson(res, 404, { error: "unknown API route" });

      // --- static frontend ---
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = normalize(join(publicDir, rel));
      if (!file.startsWith(publicDir)) { res.writeHead(403); return res.end("forbidden"); }
      const body = readFileSync(file);
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      return res.end(body);
    } catch (e) {
      if (e.code === "ENOENT") { res.writeHead(404); return res.end("not found"); }
      return sendJson(res, 500, { error: e.message });
    }
  });

  return { server, store, ledger, getScan };
}

export async function serve(cg, { port = Number(process.env.PORT ?? 8787),
  sentinelMinutes = Number(process.env.SENTINEL_MINUTES ?? 5),
  ledgerMinutes = Number(process.env.LEDGER_MINUTES ?? 10) } = {}) {
  const { server, store, ledger, getScan } = createPoolScoutServer(cg);
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  console.log(`PoolScout web UI: http://127.0.0.1:${port}  (Data by CoinGecko API)`);
  console.log(`Sentinel polling every ${sentinelMinutes} minute(s) over ${store.watchlist().length} watched token(s). Ctrl+C to stop.`);
  const tick = () => {
    if (store.watchlist().length)
      runSentinelCheck(cg, store).catch((e) => console.error(`sentinel: ${e.message}`));
  };
  tick();
  setInterval(tick, sentinelMinutes * 60000);
  // Outcome ledger: scan + record T0, then revisit every due pool
  // (+1h/+6h/+24h). Runs immediately on boot so collection never gaps
  // across restarts; revisit state is rebuilt from data/ledger.jsonl.
  const ledgerTick = async () => {
    await getScan(2, true);
    const r = await ledger.runRevisits(cg);
    const st = ledger.stats();
    console.log(`ledger: ${st.poolsRecorded} pools recorded, ${st.trackedPools} tracked, ` +
      `${st.outcomesRecorded} outcomes (${r.recorded} new), ${st.outcomesPending} pending`);
  };
  ledgerTick().catch((e) => console.error(`ledger: ${e.message}`));
  setInterval(() => ledgerTick().catch((e) => console.error(`ledger: ${e.message}`)),
    ledgerMinutes * 60000);
  console.log(`Outcome ledger collecting every ${ledgerMinutes} minute(s) (T0 scores + 1h/6h/24h revisits).`);
  return server;
}

// Zero-key web replay: same UI, fixture data, no sentinel/ledger timers,
// no network. For judges without a CoinGecko key.
export async function serveReplay({ port = Number(process.env.PORT ?? 8787) } = {}) {
  const replay = loadReplayFixture();
  const { server } = createPoolScoutServer(null, { replay });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  console.log(`PoolScout REPLAY UI: http://127.0.0.1:${port}  ` +
    `(real data captured ${replay.capturedAt}; zero key, not live)`);
  return server;
}
