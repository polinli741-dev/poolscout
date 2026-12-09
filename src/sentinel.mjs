// PoolScout — holdings sentinel (Day 4).
// Polls watchlist tokens (manual adds + Phantom holdings import) and alerts
// on liquidity drains, violent price moves, authority changes, and holder
// concentration spikes. No webhooks exist on this plan, so the agent polls
// on an interval with a small call budget: 4 calls per token per check
// (token pools + token info + top holders + deepest-pool liquidity_events).
// The liquidity_events feed (Analyst-exclusive) names the wallet that
// pulled liquidity and how much — the rug-pull early warning. Some DEXes
// are not tracked (HTTP 400); that degrades to tracked=false, never a crash.
//
// State lives in data/ (gitignored):
//   watchlist.json       [{address, label, source, addedAt}]
//   sentinel-state.json  last snapshot per token (diff baseline)
//   sentinel-alerts.jsonl  append-only alert log (the run record)
//   sentinel-runs.jsonl    append-only per-check run log
// Every alert cites the endpoint and the before/after values.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeTokenInfo, normalizeTopHolders } from "./diligence.mjs";
import { notifyAlerts } from "./notify.mjs";

export const DEFAULT_THRESHOLDS = {
  liquidityDropPct: 30, // reserve falls >= 30% since last check
  priceMovePct: 25, // |price change| >= 25% since last check
  concentrationJumpPp: 10, // top-1 ex-custody share jumps >= 10 points
  concentrationCeilingPct: 50, // top-1 ex-custody crosses 50%
  liquidityRemoveMinUsd: 500, // single remove event worth alerting on
  liquidityRemoveReservePct: 10, // ...or >= 10% of deepest-pool reserve
  liquidityRemoveCriticalPct: 30, // remove >= 30% of reserve = critical
};

// Normalize liquidity_events rows (newest first from the API).
export function normalizeLiquidityEvents(raw) {
  return (raw?.data ?? []).map((row) => {
    const a = row.attributes ?? {};
    return {
      txHash: a.tx_hash ?? null,
      kind: a.kind ?? null, // "add" | "remove"
      from: a.tx_from_address ?? null,
      at: a.block_timestamp ?? null,
      volumeUsd: num(a.volume_in_usd),
    };
  }).filter((e) => e.txHash && e.kind);
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
export const isSolanaAddress = (s) =>
  typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

export class SentinelStore {
  constructor(dataDir) {
    this.dir = dataDir;
    mkdirSync(dataDir, { recursive: true });
  }
  #read(name, fallback) {
    const file = join(this.dir, name);
    if (!existsSync(file)) return fallback;
    try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; }
  }
  #write(name, value) {
    writeFileSync(join(this.dir, name), JSON.stringify(value, null, 2));
  }
  watchlist() { return this.#read("watchlist.json", []); }
  addWatch(entry) {
    const list = this.watchlist();
    if (list.some((w) => w.address === entry.address)) return { added: false, list };
    list.push({ addedAt: new Date().toISOString(), ...entry });
    this.#write("watchlist.json", list);
    return { added: true, list };
  }
  removeWatch(address) {
    const list = this.watchlist().filter((w) => w.address !== address);
    this.#write("watchlist.json", list);
    return list;
  }
  state() { return this.#read("sentinel-state.json", {}); }
  saveState(state) { this.#write("sentinel-state.json", state); }
  logAlert(alert) {
    appendFileSync(join(this.dir, "sentinel-alerts.jsonl"), JSON.stringify(alert) + "\n");
  }
  logRun(run) {
    appendFileSync(join(this.dir, "sentinel-runs.jsonl"), JSON.stringify(run) + "\n");
  }
  recentAlerts(limit = 50) {
    const file = join(this.dir, "sentinel-alerts.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").trim().split("\n").filter(Boolean)
      .slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean).reverse();
  }
  recentRuns(limit = 20) {
    const file = join(this.dir, "sentinel-runs.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").trim().split("\n").filter(Boolean)
      .slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean).reverse();
  }
}

// One snapshot of a watched token: deepest pool for price/liquidity,
// authorities from token info, concentration from top holders.
export async function snapshotToken(cg, address, { network = "solana" } = {}) {
  const [poolsRaw, infoRaw, holdersRaw] = await Promise.all([
    cg.tokenPools({ network, address }),
    cg.tokenInfo({ network, address }),
    cg.tokenTopHolders({ network, address }),
  ]);
  const pools = (poolsRaw.data ?? []).map((raw) => {
    const a = raw.attributes ?? {};
    return {
      poolAddress: a.address ?? null,
      name: a.name ?? null,
      reserveUsd: num(a.reserve_in_usd),
      // token_price_usd is this token's price even when it is the quote side.
      priceUsd: num(a.token_price_usd) ?? num(a.base_token_price_usd),
      fdvUsd: num(a.fdv_usd),
    };
  }).sort((x, y) => (y.reserveUsd ?? -1) - (x.reserveUsd ?? -1));
  const token = normalizeTokenInfo(infoRaw);
  const holders = normalizeTopHolders(holdersRaw);
  const deepest = pools[0] ?? null;
  // Liquidity events for the deepest pool. Untracked DEX -> HTTP 400 ->
  // tracked=false (explicit, shown in snapshot), never a failed check.
  let liquidityEvents = { tracked: false, poolAddress: deepest?.poolAddress ?? null, events: [] };
  // Try the deepest pools in order (max 3): liquidity_events coverage is
  // per-DEX, so the deepest pool may be untracked while the next is not.
  for (const pool of pools.slice(0, 3)) {
    if (!pool.poolAddress) continue;
    try {
      const eventsRaw = await cg.poolLiquidityEvents({ network, address: pool.poolAddress });
      liquidityEvents = {
        tracked: true,
        poolAddress: pool.poolAddress,
        events: normalizeLiquidityEvents(eventsRaw).slice(0, 10),
      };
      break;
    } catch { /* not tracked for this DEX — try the next pool */ }
  }
  return {
    address,
    symbol: token.symbol,
    name: token.name,
    checkedAt: new Date().toISOString(),
    poolCount: pools.length,
    deepestPool: deepest?.poolAddress ?? null,
    poolName: deepest?.name ?? null,
    priceUsd: deepest?.priceUsd ?? null,
    reserveUsd: deepest?.reserveUsd ?? null,
    totalReserveUsd: pools.length
      ? pools.reduce((s, p) => s + (p.reserveUsd ?? 0), 0) : null,
    mintAuthority: token.mintAuthority,
    freezeAuthority: token.freezeAuthority,
    isHoneypot: token.isHoneypot,
    holderCount: token.holderCount,
    top1ExCustodyPct: holders.top1ExCustodyPct,
    top10ExCustodyPct: holders.top10ExCustodyPct,
    liquidityEvents,
    sources: {
      priceLiquidity: "GET /onchain/networks/solana/tokens/{address}/pools",
      authorities: "GET /onchain/networks/solana/tokens/{address}/info",
      concentration: "GET /onchain/networks/solana/tokens/{address}/top_holders",
      liquidityEvents: "GET /onchain/networks/solana/pools/{pool}/liquidity_events",
    },
    attribution: "Data by CoinGecko API",
  };
}

const fmtUsd = (v) => v === null ? "not reported"
  : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M`
  : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${v.toFixed(2)}`;

// Pure diff: prev snapshot -> curr snapshot => alerts[]. First sighting of a
// token only sets the baseline (plus standing-risk alerts for live
// authorities / extreme concentration, which matter immediately).
export function diffSnapshots(prev, curr, thresholds = DEFAULT_THRESHOLDS) {
  const alerts = [];
  const push = (type, severity, message, source) =>
    alerts.push({ at: curr.checkedAt, address: curr.address, symbol: curr.symbol,
      type, severity, message, source });

  if (!prev) {
    if (curr.mintAuthority) push("authority", "warn",
      `baseline: mint authority still held by ${curr.mintAuthority}`, curr.sources.authorities);
    if (curr.freezeAuthority) push("authority", "warn",
      `baseline: freeze authority still held by ${curr.freezeAuthority}`, curr.sources.authorities);
    if (curr.top1ExCustodyPct !== null && curr.top1ExCustodyPct >= thresholds.concentrationCeilingPct)
      push("concentration", "warn",
        `baseline: largest non-custody holder owns ${curr.top1ExCustodyPct.toFixed(2)}%`,
        curr.sources.concentration);
    return alerts;
  }

  if (prev.reserveUsd > 0 && curr.reserveUsd !== null) {
    const dropPct = ((prev.reserveUsd - curr.reserveUsd) / prev.reserveUsd) * 100;
    if (dropPct >= thresholds.liquidityDropPct)
      push("liquidity-drop", dropPct >= 60 ? "critical" : "warn",
        `deepest-pool liquidity fell ${dropPct.toFixed(1)}% (${fmtUsd(prev.reserveUsd)} -> ${fmtUsd(curr.reserveUsd)}) since ${prev.checkedAt}`,
        curr.sources.priceLiquidity);
  }
  if (curr.reserveUsd !== null && curr.reserveUsd < 100 && (prev.reserveUsd ?? 0) >= 100)
    push("liquidity-gone", "critical",
      `deepest-pool liquidity is now ${fmtUsd(curr.reserveUsd)} — pool effectively drained`,
      curr.sources.priceLiquidity);

  if (prev.priceUsd > 0 && curr.priceUsd !== null) {
    const movePct = ((curr.priceUsd - prev.priceUsd) / prev.priceUsd) * 100;
    if (Math.abs(movePct) >= thresholds.priceMovePct)
      push("price-move", movePct <= -50 ? "critical" : "warn",
        `price moved ${movePct >= 0 ? "+" : ""}${movePct.toFixed(1)}% since ${prev.checkedAt} (now $${curr.priceUsd})`,
        curr.sources.priceLiquidity);
  }

  for (const [field, label] of [["mintAuthority", "mint"], ["freezeAuthority", "freeze"]]) {
    if (prev[field] !== curr[field]) {
      if (!prev[field] && curr[field])
        push("authority", "critical",
          `${label} authority APPEARED: now held by ${curr[field]} (was none)`, curr.sources.authorities);
      else if (prev[field] && !curr[field])
        push("authority", "info",
          `${label} authority renounced (was ${prev[field]})`, curr.sources.authorities);
      else
        push("authority", "warn",
          `${label} authority changed ${prev[field]} -> ${curr[field]}`, curr.sources.authorities);
    }
  }
  if (String(prev.isHoneypot) !== String(curr.isHoneypot) &&
      (curr.isHoneypot === true || curr.isHoneypot === "yes"))
    push("honeypot", "critical", `is_honeypot flipped to ${curr.isHoneypot}`, curr.sources.authorities);

  if (prev.top1ExCustodyPct !== null && curr.top1ExCustodyPct !== null) {
    const jump = curr.top1ExCustodyPct - prev.top1ExCustodyPct;
    if (jump >= thresholds.concentrationJumpPp)
      push("concentration", "warn",
        `largest non-custody holder share jumped +${jump.toFixed(2)}pp (${prev.top1ExCustodyPct.toFixed(2)}% -> ${curr.top1ExCustodyPct.toFixed(2)}%)`,
        curr.sources.concentration);
    else if (prev.top1ExCustodyPct < thresholds.concentrationCeilingPct &&
             curr.top1ExCustodyPct >= thresholds.concentrationCeilingPct)
      push("concentration", "warn",
        `largest non-custody holder crossed ${thresholds.concentrationCeilingPct}% (now ${curr.top1ExCustodyPct.toFixed(2)}%)`,
        curr.sources.concentration);
  }

  // Liquidity-remove events not seen last check (same deepest pool only —
  // a pool switch resets the event baseline instead of false-alarming).
  const prevEvents = prev.liquidityEvents;
  const currEvents = curr.liquidityEvents;
  if (prevEvents?.tracked && currEvents?.tracked &&
      prevEvents.poolAddress === currEvents.poolAddress) {
    const seen = new Set(prevEvents.events.map((e) => e.txHash));
    for (const e of currEvents.events) {
      if (seen.has(e.txHash) || e.kind !== "remove") continue;
      const reservePct = curr.reserveUsd > 0 && e.volumeUsd !== null
        ? (e.volumeUsd / curr.reserveUsd) * 100 : null;
      const bigEnough = (e.volumeUsd ?? 0) >= thresholds.liquidityRemoveMinUsd ||
        (reservePct !== null && reservePct >= thresholds.liquidityRemoveReservePct);
      if (!bigEnough) continue;
      push("liquidity-remove",
        reservePct !== null && reservePct >= thresholds.liquidityRemoveCriticalPct
          ? "critical" : "warn",
        `liquidity REMOVE ${fmtUsd(e.volumeUsd)} by ${e.from} at ${e.at}` +
        (reservePct !== null
          ? ` (${reservePct.toFixed(1)}% of current deepest-pool reserve ${fmtUsd(curr.reserveUsd)})` : "") +
        ` tx ${e.txHash}`,
        curr.sources.liquidityEvents);
    }
  }
  return alerts;
}

export async function runSentinelCheck(cg, store, { thresholds = DEFAULT_THRESHOLDS, log = console.log } = {}) {
  const watchlist = store.watchlist();
  const state = store.state();
  const callsBefore = cg.calls;
  const allAlerts = [];
  const snapshots = [];
  for (const entry of watchlist) {
    try {
      const curr = await snapshotToken(cg, entry.address);
      const alerts = diffSnapshots(state[entry.address] ?? null, curr, thresholds);
      for (const alert of alerts) {
        store.logAlert(alert);
        log(`🚨 [${alert.severity}] ${alert.symbol ?? alert.address} ${alert.type}: ${alert.message} (source: ${alert.source})`);
      }
      state[entry.address] = curr;
      snapshots.push(curr);
      allAlerts.push(...alerts);
    } catch (e) {
      log(`sentinel: ${entry.address} check failed: ${e.message}`);
    }
  }
  store.saveState(state);
  // Optional Telegram/Discord/generic webhook push (URL from .env only,
  // never logged). Delivery failure never fails the check itself.
  const webhook = allAlerts.length
    ? await notifyAlerts(allAlerts, { log }).catch(
        () => ({ configured: 0, delivered: 0, failed: 1 }))
    : { configured: 0, delivered: 0, failed: 0 };
  const run = {
    at: new Date().toISOString(),
    watched: watchlist.length,
    checked: snapshots.length,
    alerts: allAlerts.length,
    apiCalls: cg.calls - callsBefore,
    webhook,
    attribution: "Data by CoinGecko API",
  };
  store.logRun(run);
  log(`sentinel check ${run.at}: ${run.checked}/${run.watched} token(s), ${run.alerts} alert(s), ${run.apiCalls} API call(s)`);
  return { run, alerts: allAlerts, snapshots };
}

// Read-only holdings lookup via public Solana JSON-RPC (no key, no signing):
// SPL token accounts owned by a wallet, largest first. Used after a Phantom
// connect to import holdings into the watchlist.
export async function fetchWalletHoldings(walletAddress, { rpcUrl = "https://api.mainnet-beta.solana.com", limit = 20 } = {}) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner",
      params: [walletAddress,
        { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
        { encoding: "jsonParsed" }],
    }),
  });
  if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`Solana RPC: ${body.error.message ?? "unknown error"}`);
  const holdings = (body.result?.value ?? [])
    .map((acc) => {
      const info = acc.account?.data?.parsed?.info ?? {};
      return {
        mint: info.mint ?? null,
        uiAmount: info.tokenAmount?.uiAmount ?? 0,
        decimals: info.tokenAmount?.decimals ?? null,
      };
    })
    .filter((h) => h.mint && h.uiAmount > 0)
    .sort((a, b) => b.uiAmount - a.uiAmount)
    .slice(0, limit);
  return holdings;
}
