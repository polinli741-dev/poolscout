// PoolScout — outcome ledger (track record).
//
// Every radar scan is written to an append-only ledger at T0 with the
// pool's risk score/light, liquidity and price. A stratified sample
// (up to N pools per light per scan, so red/yellow/green are all
// represented) is then automatically revisited at +1h, +6h and +24h:
// the same pool is fetched again and its outcome recorded — liquidity
// and price change, and whether it died (pool gone, reserve drained
// below $100, or liquidity/price down >= 90% from T0).
//
// This is the agent proving its own scores against what actually
// happened. Sample sizes are always reported next to the rates;
// unknown outcomes are counted as unknown, never as survived.
// Ledger data lives in data/ledger.jsonl (gitignored); a summary can
// be exported for publication. Scores are PoolScout's own heuristic,
// not a CoinGecko field. Market data: Data by CoinGecko API.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePool } from "./radar.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const HORIZONS = [
  { id: "1h", ms: 3600_000 },
  { id: "6h", ms: 6 * 3600_000 },
  { id: "24h", ms: 24 * 3600_000 },
];
const DEAD_RESERVE_USD = 100;
const DEAD_DROP_PCT = -90;

export class Ledger {
  constructor(dataDir = join(root, "data")) {
    this.dataDir = dataDir;
    this.file = join(dataDir, "ledger.jsonl");
    this.t0 = new Map(); // poolAddress -> t0 record (first sighting only)
    this.outcomes = new Map(); // `${poolAddress}|${horizon}` -> outcome
    this.load();
  }

  load() {
    if (!existsSync(this.file)) return;
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec.type === "t0" && !this.t0.has(rec.poolAddress))
        this.t0.set(rec.poolAddress, rec);
      else if (rec.type === "outcome")
        this.outcomes.set(`${rec.poolAddress}|${rec.horizon}`, rec);
    }
  }

  append(rec) {
    mkdirSync(this.dataDir, { recursive: true });
    appendFileSync(this.file, JSON.stringify(rec) + "\n");
  }

  // Record one radar scan at T0. First sighting of a pool wins (later
  // scans of the same pool do not rewrite history). Up to `perLight`
  // newly-seen pools of each light are marked tracked for revisits.
  recordScan(scan, { perLight = 2 } = {}) {
    const picked = { red: 0, yellow: 0, green: 0 };
    let added = 0, tracked = 0;
    for (const p of scan.pools) {
      if (!p.poolAddress || this.t0.has(p.poolAddress)) continue;
      const track = picked[p.light] < perLight;
      if (track) { picked[p.light] += 1; tracked += 1; }
      const rec = {
        type: "t0",
        poolAddress: p.poolAddress,
        baseToken: p.baseToken ?? null,
        name: p.name ?? null,
        dex: p.dex ?? null,
        light: p.light,
        score: p.score,
        signals: p.signals ?? [],
        reserveUsd: p.reserveUsd ?? null,
        priceUsd: p.priceUsd ?? null,
        fdvUsd: p.fdvUsd ?? null,
        poolCreatedAt: p.createdAt ?? null,
        scannedAt: scan.scannedAt,
        tracked: track,
        source: "GET /onchain/pools/megafilter?networks=solana",
        attribution: "Data by CoinGecko API",
      };
      this.t0.set(rec.poolAddress, rec);
      this.append(rec);
      added += 1;
    }
    return { added, tracked, total: this.t0.size };
  }

  dueRevisits(now = Date.now()) {
    const due = [];
    for (const rec of this.t0.values()) {
      if (!rec.tracked) continue;
      const t0 = Date.parse(rec.scannedAt);
      for (const h of HORIZONS) {
        if (now - t0 < h.ms) continue;
        if (this.outcomes.has(`${rec.poolAddress}|${h.id}`)) continue;
        due.push({ rec, horizon: h.id, dueAt: t0 + h.ms });
      }
    }
    // Longest horizon / most overdue first so 24h outcomes land promptly.
    return due.sort((a, b) => a.dueAt - b.dueAt);
  }

  classify(t0, now) {
    // now: normalized pool or null when the pool no longer resolves.
    // Multi-signal rule (v2, 2026-12-09): reserve_in_usd alone is NOT
    // death. On pumpswap and meteora-dbc the reserve field collapses
    // to ~$0 while the token keeps trading at a higher price with
    // six-figure volume (DBC graduation migrates liquidity to DAMM;
    // PumpSwap reserve reporting zeroes out) — the first 1h batch had
    // green "deaths" up +63%/+182%. Dead therefore needs confirmation:
    // pool gone, price down >= 90%, or reserve collapsed AND price
    // down >= 50%. Reserve collapsed with price held = "migrated"
    // (liquidity moved / field not meaningful), excluded from rates.
    if (!now) return { status: "dead", reason: "pool no longer returned by CoinGecko onchain" };
    const pct = (from, to) =>
      from !== null && from > 0 && to !== null ? ((to - from) / from) * 100 : null;
    const reserveChangePct = pct(t0.reserveUsd, now.reserveUsd);
    const priceChangePct = pct(t0.priceUsd, now.priceUsd);
    const base = { reserveChangePct, priceChangePct };
    if (priceChangePct !== null && priceChangePct <= DEAD_DROP_PCT)
      return { status: "dead", reason: `price down ${Math.abs(priceChangePct).toFixed(1)}% from T0`, ...base };
    const reserveCollapsed =
      (now.reserveUsd !== null && now.reserveUsd < DEAD_RESERVE_USD &&
        reserveChangePct !== null && reserveChangePct <= DEAD_DROP_PCT) ||
      (reserveChangePct !== null && reserveChangePct <= -99);
    if (reserveCollapsed && priceChangePct !== null && priceChangePct <= -50)
      return { status: "dead", reason: `reserve collapsed and price down ${Math.abs(priceChangePct).toFixed(1)}% from T0 (multi-signal)`, ...base };
    if (reserveCollapsed)
      return { status: "migrated", reason: `reserve field collapsed to $${Math.round(now.reserveUsd ?? 0)} but price ${priceChangePct === null ? "unreported" : (priceChangePct >= 0 ? "+" : "") + priceChangePct.toFixed(1) + "%"} — liquidity migrated or reserve not reported for this DEX (${t0.dex ?? "unknown"}), not counted as dead`, ...base };
    if (now.reserveUsd === null)
      return { status: "unknown", reason: "reserve unreported at revisit and price did not confirm death", ...base };
    return { status: "survived", reason: "pool still trading with liquidity at revisit", ...base };
  }

  // Re-derive an already-recorded outcome under the current (v2)
  // multi-signal rule from its stored numbers. The append-only ledger
  // is never rewritten; statistics and display use this effective
  // status and keep the original alongside for audit.
  effectiveOutcome(t0, outcome) {
    if (!outcome) return null;
    if (outcome.status === "unknown" && /fetch failed/.test(outcome.reason ?? ""))
      return outcome;
    const poolGone = outcome.reserveUsd === null && outcome.priceUsd === null;
    const verdict = this.classify(t0, poolGone ? null : {
      reserveUsd: outcome.reserveUsd, priceUsd: outcome.priceUsd,
    });
    if (verdict.status === outcome.status) return outcome;
    return { ...outcome, status: verdict.status, reason: verdict.reason,
      originalStatus: outcome.status, reclassified: "v2 multi-signal rule" };
  }

  // Fetch every due pool (bounded per run) and append its outcome.
  async runRevisits(cg, { now = Date.now(), limit = 60 } = {}) {
    const due = this.dueRevisits(now).slice(0, limit);
    let recorded = 0, errors = 0;
    for (const { rec, horizon } of due) {
      let pool = null, fetchError = null;
      try {
        const res = await cg.poolByAddress({ address: rec.poolAddress });
        pool = res.data ? normalizePool(res.data, now) : null;
      } catch (e) {
        // 404 = pool gone (a real outcome); anything else is unknown,
        // recorded as such and never counted as survived.
        if (/HTTP 404/.test(e.message)) pool = null;
        else fetchError = e.message;
      }
      const verdict = fetchError
        ? { status: "unknown", reason: `revisit fetch failed: ${fetchError}` }
        : this.classify(rec, pool);
      const outcome = {
        type: "outcome",
        poolAddress: rec.poolAddress,
        horizon,
        at: new Date(now).toISOString(),
        hoursAfterT0: (now - Date.parse(rec.scannedAt)) / 3600_000,
        status: verdict.status,
        reason: verdict.reason,
        reserveUsd: pool?.reserveUsd ?? null,
        priceUsd: pool?.priceUsd ?? null,
        fdvUsd: pool?.fdvUsd ?? null,
        reserveChangePct: verdict.reserveChangePct ?? null,
        priceChangePct: verdict.priceChangePct ?? null,
        source: "GET /onchain/networks/solana/pools/{address}",
        attribution: "Data by CoinGecko API",
      };
      this.outcomes.set(`${rec.poolAddress}|${horizon}`, outcome);
      this.append(outcome);
      recorded += 1;
      if (fetchError) errors += 1;
    }
    return { due: due.length, recorded, errors, apiCalls: cg.calls };
  }

  stats(now = Date.now()) {
    const tracked = [...this.t0.values()].filter((r) => r.tracked);
    const byLight = {};
    for (const light of ["red", "yellow", "green"]) {
      byLight[light] = { tracked: tracked.filter((r) => r.light === light).length, horizons: {} };
      for (const h of HORIZONS) {
        const rows = tracked
          .filter((r) => r.light === light)
          .map((r) => this.effectiveOutcome(r, this.outcomes.get(`${r.poolAddress}|${h.id}`)))
          .filter(Boolean);
        const dead = rows.filter((o) => o.status === "dead").length;
        const survived = rows.filter((o) => o.status === "survived").length;
        const migrated = rows.filter((o) => o.status === "migrated").length;
        const unknown = rows.filter((o) => o.status === "unknown").length;
        const decided = dead + survived;
        byLight[light].horizons[h.id] = {
          n: rows.length, dead, survived, migrated, unknown,
          deathRatePct: decided ? (dead / decided) * 100 : null,
          survivalRatePct: decided ? (survived / decided) * 100 : null,
        };
      }
    }
    const firstT0 = tracked.length
      ? tracked.map((r) => r.scannedAt).sort()[0] : null;
    const nextDue = this.dueRevisits(now).length;
    const pending = tracked.length * HORIZONS.length - this.outcomes.size;
    return {
      generatedAt: new Date(now).toISOString(),
      poolsRecorded: this.t0.size,
      trackedPools: tracked.length,
      firstT0,
      outcomesRecorded: this.outcomes.size,
      outcomesPending: Math.max(0, pending),
      outcomesDueNow: nextDue,
      byLight,
      methodology:
        "Every radar scan is recorded at T0 (first sighting per pool). " +
        "Up to 2 newly-seen pools per light per scan are tracked and " +
        "revisited at +1h/+6h/+24h. Dead needs multi-signal " +
        "confirmation (v2 rule, 2026-12-09): pool gone, price down " +
        ">= 90%, or reserve collapsed AND price down >= 50%. Reserve " +
        "collapsed with price held (pumpswap/meteora-dbc reserve " +
        "field zeroes on migration) is 'migrated', excluded from " +
        "rates. Historical outcomes are re-derived under v2 from " +
        "stored numbers; the append-only ledger is never rewritten. " +
        "Unknown outcomes are excluded from rates and shown " +
        "separately. Scores are " +
        "PoolScout's own heuristic, not a CoinGecko field.",
      attribution: "Data by CoinGecko API",
    };
  }

  recent(limit = 50) {
    const rows = [...this.t0.values()]
      .filter((r) => r.tracked)
      .sort((a, b) => Date.parse(b.scannedAt) - Date.parse(a.scannedAt))
      .slice(0, limit)
      .map((r) => ({
        ...r,
        outcomes: Object.fromEntries(HORIZONS.map((h) => [
          h.id, this.effectiveOutcome(r, this.outcomes.get(`${r.poolAddress}|${h.id}`)),
        ])),
      }));
    return rows;
  }
}
