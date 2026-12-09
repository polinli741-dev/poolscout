// PoolScout — due-diligence pipeline (Day 2).
// For one Solana token (optionally in the context of a radar pool) it pulls
// token info + top holders from CoinGecko onchain endpoints and produces a
// DD memo where EVERY finding cites its source endpoint and the raw value it
// came from. No number without a source: that is the AI Agents track lens
// ("are its answers grounded in data?") made literal.
//
// Score: 0 (calm) .. 100 (stay away), sum of named finding points, capped.
// Unknown data is reported as unknown and still costs points — silence from
// an endpoint is itself a risk signal for a minutes-old token, never a pass.
//
// Dual-source rule: mint/freeze authority is cross-checked against the
// Solana mint account itself (src/rpc.mjs). A CoinGecko-vs-chain mismatch
// is flagged red in the memo — one of the sources is stale or wrong, and
// either way the authority picture cannot be trusted at face value.

import { compareAuthorities, fetchMintAuthorities } from "./rpc.mjs";
import { exitFindings, simulateExit } from "./jupiter.mjs";

const num = (v) => (v === null || v === undefined ? null : Number(v));
const usd = (v) =>
  v === null || Number.isNaN(v)
    ? "not reported"
    : v >= 1e6
      ? `$${(v / 1e6).toFixed(2)}M`
      : v >= 1e3
        ? `$${(v / 1e3).toFixed(1)}k`
        : `$${v.toFixed(2)}`;
const pct = (v) => (v === null || Number.isNaN(v) ? "not reported" : `${v.toFixed(2)}%`);

// Labels CoinGecko attaches to pool/LP custody accounts in top_holders.
// Those balances are liquidity, not a whale — concentration is computed
// both raw and excluding them, and the memo shows both.
const CUSTODY_LABEL = /^(lp|pool authority|liquidity pool|pool)$/i;

const normalizeAuthority = (v) =>
  v === null || v === undefined || v === false || v === "no" ? null : v;

export function normalizeTokenInfo(raw) {
  const a = raw?.data?.attributes ?? {};
  const dist = a.holders?.distribution_percentage ?? null;
  return {
    address: a.address ?? null,
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    decimals: a.decimals ?? null,
    coingeckoCoinId: a.coingecko_coin_id ?? null,
    gtScore: num(a.gt_score),
    gtVerified: a.gt_verified ?? null,
    holderCount: a.holders?.count ?? null,
    holderDistribution: dist
      ? {
          top10Pct: num(dist.top_10),
          next10Pct: num(dist["11_20"]),
          next20Pct: num(dist["21_40"]),
          restPct: num(dist.rest),
        }
      : null,
    holdersUpdatedAt: a.holders?.last_updated ?? null,
    // CoinGecko reports null or the string "no" when no authority is held;
    // a base58 address means the authority is still live.
    mintAuthority: normalizeAuthority(a.mint_authority),
    freezeAuthority: normalizeAuthority(a.freeze_authority),
    isHoneypot: a.is_honeypot ?? null,
    developerAddress: a.developer_address ?? null,
    developerHoldingPct: num(a.developer_holding_percentage),
    launchpad: a.launchpad_details
      ? {
          graduationPct: num(a.launchpad_details.graduation_percentage),
          completed: a.launchpad_details.completed ?? null,
        }
      : null,
    hasWebsite: Array.isArray(a.websites) && a.websites.length > 0,
    hasTwitter: Boolean(a.twitter_handle),
    hasTelegram: Boolean(a.telegram_handle),
  };
}

export function normalizeTopHolders(raw) {
  const attrs = raw?.data?.attributes ?? {};
  const holders = (attrs.holders ?? []).map((h) => ({
    rank: h.rank ?? null,
    address: h.address ?? null,
    label: h.label ?? null,
    percentage: num(h.percentage),
    valueUsd: num(h.value),
    isCustody: Boolean(h.label && CUSTODY_LABEL.test(h.label.trim())),
  }));
  const sum = (list) =>
    list.length ? list.reduce((s, h) => s + (h.percentage ?? 0), 0) : null;
  const nonCustody = holders.filter((h) => !h.isCustody);
  return {
    lastUpdatedAt: attrs.last_updated_at ?? null,
    holders,
    custodyCount: holders.length - nonCustody.length,
    top1Pct: holders[0]?.percentage ?? null,
    top10Pct: sum(holders.slice(0, 10)),
    top1ExCustodyPct: nonCustody[0]?.percentage ?? null,
    top10ExCustodyPct: sum(nonCustody.slice(0, 10)),
  };
}

// --- Wash-trading forensics over recent trades ---
// Organic flow: many wallets, mostly one-directional per wallet, volume
// spread out. Manufactured flow: the same wallets on both sides
// (ping-pong), one wallet dominating volume, many trades from few wallets,
// CoinGecko's own is_anomalous flags. Each signal is computed from the raw
// trade rows and cited; the wash subtotal is capped so it cannot swamp the
// structural checks.
export function normalizeTrades(raw) {
  return (raw?.data ?? []).map((row) => {
    const a = row.attributes ?? {};
    return {
      wallet: a.tx_from_address ?? null,
      kind: a.kind ?? null,
      volumeUsd: num(a.volume_in_usd),
      timestamp: a.block_timestamp ?? null,
      poolAddress: a.pool_address ?? null,
      isAnomalous: a.is_anomalous ?? null,
    };
  }).filter((t) => t.wallet && (t.kind === "buy" || t.kind === "sell"));
}

export function analyzeWashTrading(trades, { poolReserveUsd = null } = {}) {
  const byWallet = new Map();
  let totalVolume = 0, buyVolume = 0, sellVolume = 0, anomalous = 0;
  for (const t of trades) {
    const vol = t.volumeUsd ?? 0;
    totalVolume += vol;
    if (t.kind === "buy") buyVolume += vol; else sellVolume += vol;
    if (t.isAnomalous === true) anomalous += 1;
    const w = byWallet.get(t.wallet) ?? { buys: 0, sells: 0, buyVol: 0, sellVol: 0, trades: 0 };
    w.trades += 1;
    if (t.kind === "buy") { w.buys += 1; w.buyVol += vol; }
    else { w.sells += 1; w.sellVol += vol; }
    byWallet.set(t.wallet, w);
  }
  const wallets = [...byWallet.entries()];
  const bothSides = wallets.filter(([, w]) => w.buys > 0 && w.sells > 0);
  // Ping-pong volume: for wallets on both sides, twice the smaller side is
  // the volume that could be self-dealing round trips.
  const pingPongVolume = bothSides.reduce(
    (s, [, w]) => s + 2 * Math.min(w.buyVol, w.sellVol), 0);
  const topWallet = wallets.sort(
    (a, b) => (b[1].buyVol + b[1].sellVol) - (a[1].buyVol + a[1].sellVol))[0] ?? null;
  const share = (v) => (totalVolume > 0 ? (v / totalVolume) * 100 : null);
  return {
    sampleTrades: trades.length,
    uniqueWallets: byWallet.size,
    totalVolumeUsd: totalVolume,
    buyVolumeUsd: buyVolume,
    sellVolumeUsd: sellVolume,
    bothSidesWallets: bothSides.length,
    pingPongVolumeUsd: pingPongVolume,
    pingPongSharePct: share(pingPongVolume),
    topWalletAddress: topWallet?.[0] ?? null,
    topWalletSharePct: topWallet
      ? share(topWallet[1].buyVol + topWallet[1].sellVol) : null,
    tradesPerWallet: byWallet.size ? trades.length / byWallet.size : null,
    anomalousTrades: anomalous,
    anomalousSharePct: trades.length ? (anomalous / trades.length) * 100 : null,
    // Turnover vs pool depth: volume many times the reserve in a short
    // window is hard to explain with organic flow alone.
    volumeToReserveRatio:
      poolReserveUsd && poolReserveUsd > 0 ? totalVolume / poolReserveUsd : null,
    newestTradeAt: trades[0]?.timestamp ?? null,
    oldestTradeAt: trades[trades.length - 1]?.timestamp ?? null,
  };
}

// --- Holder trend (holders_chart) + top traders ---
// Concentration is a snapshot; these two Analyst endpoints add direction:
// is the holder base growing or bleeding, and has one wallet already
// extracted most of the profit (insider-exit shape)?
export function normalizeHoldersChart(raw) {
  const list = raw?.data?.attributes?.token_holders_list ?? [];
  const points = list
    .map(([at, count]) => ({ at, count: num(count) }))
    .filter((p) => p.at && p.count !== null);
  if (!points.length) return { points: [], first: null, latest: null, peak: null };
  const peak = points.reduce((m, p) => (p.count > m.count ? p : m), points[0]);
  const latest = points[points.length - 1];
  const first = points[0];
  return {
    points,
    first,
    latest,
    peak,
    changeFromFirstPct: first.count > 0
      ? ((latest.count - first.count) / first.count) * 100 : null,
    drawdownFromPeakPct: peak.count > 0
      ? ((peak.count - latest.count) / peak.count) * 100 : null,
  };
}

export function normalizeTopTraders(raw) {
  const traders = (raw?.data?.attributes?.traders ?? []).map((t) => ({
    address: t.address ?? null,
    realizedPnlUsd: num(t.realized_pnl_usd),
    unrealizedPnlUsd: num(t.unrealized_pnl_usd),
    buyCount: t.total_buy_count ?? null,
    sellCount: t.total_sell_count ?? null,
    totalBuyUsd: num(t.total_buy_usd),
    totalSellUsd: num(t.total_sell_usd),
  }));
  const profitable = traders.filter((t) => (t.realizedPnlUsd ?? 0) > 0);
  const totalRealized = profitable.reduce((s, t) => s + t.realizedPnlUsd, 0);
  const top = profitable[0] ?? null;
  return {
    traders,
    topTrader: top,
    totalRealizedPnlUsd: totalRealized,
    topShareOfRealizedPct: top && totalRealized > 0
      ? (top.realizedPnlUsd / totalRealized) * 100 : null,
    // Wallets that only ever sold — airdrop/insider distribution shape.
    sellOnlyCount: traders.filter(
      (t) => (t.sellCount ?? 0) > 0 && !(t.buyCount ?? 0)).length,
  };
}

function holderTrendFindings(chart, add, source) {
  if (!chart || !chart.points.length) {
    add("holder trend", "unknown", 3,
      "holders_chart returned no snapshots — holder-base direction cannot be verified",
      source);
    return;
  }
  const { first, latest, peak, drawdownFromPeakPct } = chart;
  const base = `holders ${first.count} (${first.at}) -> peak ${peak.count} (${peak.at}) -> ${latest.count} (${latest.at}), ${chart.points.length} snapshots`;
  if (drawdownFromPeakPct !== null && drawdownFromPeakPct >= 30) {
    add("holder trend", "warn", 5,
      `${base}; holder base is down ${drawdownFromPeakPct.toFixed(1)}% from peak — holders are leaving`,
      source);
  } else {
    add("holder trend", "pass", 0, base, source);
  }
}

function topTraderFindings(topTraders, add, source) {
  if (!topTraders || !topTraders.traders.length) {
    add("top traders", "unknown", 3,
      "top_traders returned no rows — profit extraction cannot be verified", source);
    return;
  }
  const top = topTraders.topTrader;
  if (top && topTraders.topShareOfRealizedPct !== null &&
      topTraders.topShareOfRealizedPct >= 50 && top.realizedPnlUsd >= 100) {
    add("top traders", "warn", 5,
      `one wallet (${top.address}) took ${usd(top.realizedPnlUsd)} realized PnL — ` +
      `${topTraders.topShareOfRealizedPct.toFixed(1)}% of all realized profit in the ` +
      `top-${topTraders.traders.length} list; insider-exit shape`, source);
  } else if (top) {
    add("top traders", "pass", 0,
      `top realized PnL ${usd(top.realizedPnlUsd)} by ${top.address}` +
      (topTraders.topShareOfRealizedPct !== null
        ? ` (${topTraders.topShareOfRealizedPct.toFixed(1)}% of top-list realized profit)` : "") +
      `; ${topTraders.sellOnlyCount} sell-only wallet(s) in list`, source);
  } else {
    add("top traders", "pass", 0,
      `no wallet in the top-${topTraders.traders.length} list has positive realized PnL yet; ` +
      `${topTraders.sellOnlyCount} sell-only wallet(s)`, source);
  }
}

// --- OHLCV candles (pool price path) ---
// A sparkline is not decoration: a pool that already round-tripped -80%
// intraday is a different risk from one that ground sideways. Candles come
// newest-first as [ts, open, high, low, close, volumeUsd].
export function normalizeOhlcv(raw) {
  const rows = raw?.data?.attributes?.ohlcv_list ?? [];
  const candles = rows
    .map(([ts, open, high, low, close, volumeUsd]) => ({
      at: ts ? new Date(ts * 1000).toISOString() : null,
      open: num(open), high: num(high), low: num(low), close: num(close),
      volumeUsd: num(volumeUsd),
    }))
    .filter((c) => c.at && c.close !== null)
    .reverse(); // oldest -> newest for charting
  if (!candles.length)
    return { candles: [], firstClose: null, lastClose: null,
      changePct: null, high: null, low: null, maxDrawdownPct: null,
      totalVolumeUsd: null };
  const firstClose = candles[0].close;
  const lastClose = candles[candles.length - 1].close;
  let peak = -Infinity, maxDrawdownPct = 0;
  for (const c of candles) {
    peak = Math.max(peak, c.high ?? c.close);
    if (peak > 0) maxDrawdownPct = Math.max(
      maxDrawdownPct, ((peak - (c.low ?? c.close)) / peak) * 100);
  }
  return {
    candles, firstClose, lastClose,
    changePct: firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : null,
    high: Math.max(...candles.map((c) => c.high ?? c.close)),
    low: Math.min(...candles.map((c) => c.low ?? c.close)),
    maxDrawdownPct,
    totalVolumeUsd: candles.reduce((s, c) => s + (c.volumeUsd ?? 0), 0),
  };
}

function ohlcvFinding(ohlcv, add, source) {
  if (!ohlcv || !ohlcv.candles.length) {
    add("price path (OHLCV)", "unknown", 3,
      "ohlcv endpoint returned no candles — intraday price path unverified",
      source, { candles: 0 });
    return;
  }
  const n = ohlcv.candles.length;
  // Absolute candle prices are pool-denominated and can disagree with the
  // USD spot, so evidence cites only unit-free moves: change, drawdown, vol.
  const base = `${n} x 5m candles (${ohlcv.candles[0].at} -> ${ohlcv.candles[n - 1].at}): ` +
    `close ${ohlcv.changePct >= 0 ? "+" : ""}${ohlcv.changePct?.toFixed(1)}% over window, ` +
    `worst peak-to-trough -${ohlcv.maxDrawdownPct.toFixed(1)}%, ` +
    `volume ${usd(ohlcv.totalVolumeUsd)}`;
  const raw = { candles: n, firstClose: ohlcv.firstClose,
    lastClose: ohlcv.lastClose, changePct: ohlcv.changePct,
    high: ohlcv.high, low: ohlcv.low,
    maxDrawdownPct: ohlcv.maxDrawdownPct,
    totalVolumeUsd: ohlcv.totalVolumeUsd };
  if (ohlcv.maxDrawdownPct >= 70)
    add("price path (OHLCV)", "fail", 10,
      `${base} — this pool has already collapsed once in the window`, source, raw);
  else if (ohlcv.maxDrawdownPct >= 40)
    add("price path (OHLCV)", "warn", 5, base, source, raw);
  else add("price path (OHLCV)", "pass", 0, base, source, raw);
}

const WASH_CAP = 25;

function washFindings(wash, add, source) {
  if (!wash || wash.sampleTrades === 0) {
    add("wash trading", "unknown", 5,
      "recent-trades endpoint returned no trades — flow authenticity cannot be verified",
      source);
    return;
  }
  const n = wash.sampleTrades;
  const base = `last ${n} trades: ${wash.uniqueWallets} unique wallets, ` +
    `volume ${usd(wash.totalVolumeUsd)} (buys ${usd(wash.buyVolumeUsd)}, sells ${usd(wash.sellVolumeUsd)})`;
  let washPoints = 0;
  const cap = (points) => {
    const allowed = Math.max(0, Math.min(points, WASH_CAP - washPoints));
    washPoints += allowed;
    return allowed;
  };
  // Ping-pong (same wallets both sides) — needs a real sample to judge.
  if (n >= 20 && wash.pingPongSharePct !== null) {
    const s = wash.pingPongSharePct;
    if (s >= 50) add("wash trading: ping-pong wallets", "fail", cap(15),
      `${base}; ${wash.bothSidesWallets} wallet(s) traded both sides and up to ` +
      `${s.toFixed(1)}% of volume is round-trip (ping-pong) flow`, source);
    else if (s >= 30) add("wash trading: ping-pong wallets", "warn", cap(10),
      `${base}; ${wash.bothSidesWallets} wallet(s) traded both sides, ` +
      `${s.toFixed(1)}% of volume is round-trip flow`, source);
    else if (s >= 15) add("wash trading: ping-pong wallets", "warn", cap(5),
      `${base}; ${wash.bothSidesWallets} wallet(s) traded both sides, ` +
      `${s.toFixed(1)}% of volume is round-trip flow`, source);
    else add("wash trading: ping-pong wallets", "pass", 0,
      `${base}; only ${s.toFixed(1)}% of volume is both-sides round-trip flow`, source);
  } else {
    add("wash trading: ping-pong wallets", "unknown", cap(5),
      `${base} — sample under 20 trades, too small to judge flow authenticity`, source);
  }
  // One wallet dominating volume.
  if (wash.topWalletSharePct !== null && n >= 10) {
    const s = wash.topWalletSharePct;
    if (s >= 40) add("wash trading: dominant wallet", "warn", cap(10),
      `top wallet ${wash.topWalletAddress} is ${s.toFixed(1)}% of recent volume`, source);
    else if (s >= 25) add("wash trading: dominant wallet", "warn", cap(5),
      `top wallet ${wash.topWalletAddress} is ${s.toFixed(1)}% of recent volume`, source);
    else add("wash trading: dominant wallet", "pass", 0,
      `top wallet is ${s.toFixed(1)}% of recent volume (spread across ${wash.uniqueWallets} wallets)`,
      source);
  }
  // Many trades, few wallets.
  if (wash.tradesPerWallet !== null && n >= 20) {
    if (wash.tradesPerWallet >= 5 && wash.uniqueWallets < 20)
      add("wash trading: trades per wallet", "warn", cap(10),
        `${wash.tradesPerWallet.toFixed(1)} trades per wallet across only ` +
        `${wash.uniqueWallets} wallets — flow is concentrated, not broad`, source);
    else if (wash.tradesPerWallet >= 3)
      add("wash trading: trades per wallet", "warn", cap(5),
        `${wash.tradesPerWallet.toFixed(1)} trades per wallet (${wash.uniqueWallets} wallets)`,
        source);
  }
  // CoinGecko's own anomaly flags.
  if (wash.anomalousTrades > 0) {
    const s = wash.anomalousSharePct ?? 0;
    add("wash trading: anomalous trades", s >= 10 ? "warn" : "pass",
      s >= 10 ? cap(10) : 0,
      `${wash.anomalousTrades}/${n} trades flagged is_anomalous=true by CoinGecko (${s.toFixed(1)}%)`,
      source);
  }
  // Turnover vs pool depth.
  if (wash.volumeToReserveRatio !== null && wash.volumeToReserveRatio >= 3) {
    add("wash trading: volume vs liquidity", "warn", cap(5),
      `recent-trade volume ${usd(wash.totalVolumeUsd)} is ` +
      `${wash.volumeToReserveRatio.toFixed(1)}x the pool liquidity reserve — ` +
      `turnover this high vs depth suggests churn, not accumulation`, source);
  }
}

// pool: a normalized radar pool (src/radar.mjs) or null for address-only DD.
// wash: analyzeWashTrading() output, or null when trades were not fetched.
// rpc: fetchMintAuthorities() output, or null when the RPC read failed.
// chart / topTraders: normalized holders_chart / top_traders, or null.
// exit: simulateExit() output (Jupiter), ohlcv: normalizeOhlcv() output.
//   undefined = not assessed (unit tests); null = attempted, unavailable.
// Every finding carries `raw`: the exact values behind the evidence text,
// so the UI evidence drawer can show the numbers, not just the prose.
export function assessDiligence({ token, holders, pool = null, wash = null,
  rpc = null, chart = null, topTraders = null, exit = undefined,
  ohlcv = undefined }) {
  const findings = [];
  const add = (check, verdict, points, evidence, source, raw = null) =>
    findings.push({ check, verdict, points, evidence, source, raw });
  const INFO = "GET /onchain/networks/solana/tokens/{address}/info";
  const HOLDERS = "GET /onchain/networks/solana/tokens/{address}/top_holders";
  const MEGA = "GET /onchain/pools/megafilter?networks=solana";
  const TRADES = "GET /onchain/networks/solana/tokens/{address}/trades";
  const RPC = "Solana JSON-RPC getAccountInfo (mint account, jsonParsed)";
  const CHART = "GET /onchain/networks/solana/tokens/{address}/holders_chart";
  const TOP_TRADERS = "GET /onchain/networks/solana/tokens/{address}/top_traders";
  const OHLCV = "GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5";
  const JUPITER = "GET https://lite-api.jup.ag/swap/v1/quote (Jupiter, keyless)";

  // --- Authorities: can supply be inflated / wallets frozen? ---
  if (token.mintAuthority) {
    add("mint authority", "fail", 25,
      `mint authority still held by ${token.mintAuthority} — supply can be inflated`, INFO,
      { mint_authority: token.mintAuthority });
  } else {
    add("mint authority", "pass", 0,
      "no mint authority reported (mint_authority null or 'no')", INFO,
      { mint_authority: null });
  }
  if (token.freezeAuthority) {
    add("freeze authority", "fail", 20,
      `freeze authority still held by ${token.freezeAuthority} — holder wallets can be frozen`, INFO,
      { freeze_authority: token.freezeAuthority });
  } else {
    add("freeze authority", "pass", 0,
      "no freeze authority reported (freeze_authority null or 'no')", INFO,
      { freeze_authority: null });
  }
  if (token.isHoneypot === true || token.isHoneypot === "yes") {
    add("honeypot", "fail", 40, `is_honeypot=${token.isHoneypot}`, INFO,
      { is_honeypot: token.isHoneypot });
  } else if (token.isHoneypot === false || token.isHoneypot === "no") {
    add("honeypot", "pass", 0, `is_honeypot=${token.isHoneypot}`, INFO,
      { is_honeypot: token.isHoneypot });
  } else {
    add("honeypot", "unknown", 5,
      `is_honeypot=${token.isHoneypot ?? "not reported"} — sellability not verified`, INFO);
  }

  // --- Dual-source authority cross-check (CoinGecko vs Solana RPC) ---
  const cross = compareAuthorities(token, rpc);
  if (cross.status === "unavailable") {
    add("authority cross-check (RPC)", "unknown", 0,
      "Solana RPC mint read unavailable — authority fields rest on CoinGecko alone this run",
      RPC);
  } else if (cross.status === "mismatch") {
    for (const m of cross.mismatches) {
      add(`authority mismatch: ${m.label}`, "fail", 15,
        `🔴 SOURCES DISAGREE on ${m.label} authority — CoinGecko reports ` +
        `${m.coingecko ?? "none"}, Solana mint account reports ${m.onchain ?? "none"} ` +
        `(slot ${rpc.slot ?? "?"}). Trust the chain value; the discrepancy itself is a risk signal`,
        `${INFO} vs ${RPC}`);
    }
  } else {
    add("authority cross-check (RPC)", "pass", 0,
      `CoinGecko and Solana mint account agree: mint authority ` +
      `${rpc.mintAuthority ?? "none"}, freeze authority ${rpc.freezeAuthority ?? "none"} ` +
      `(${rpc.program}, slot ${rpc.slot ?? "?"})`, RPC);
  }
  for (const risk of cross.extensionRisks) {
    add(`token-2022: ${risk.kind}`, "fail", 15, risk.detail, RPC);
  }

  // --- Holder concentration (excl. LP/pool custody) ---
  if (!holders.holders.length) {
    add("holder concentration", "unknown", 15,
      "top_holders returned an empty list — concentration cannot be verified yet", HOLDERS);
  } else {
    const t1 = holders.top1ExCustodyPct;
    const t10 = holders.top10ExCustodyPct;
    const custodyNote = holders.custodyCount
      ? ` (${holders.custodyCount} LP/pool custody account(s) excluded; raw top-10 ${pct(holders.top10Pct)})`
      : "";
    if (t1 !== null && t1 >= 50) {
      add("holder concentration", "fail", 25,
        `largest non-custody holder owns ${pct(t1)}; top-10 ex-custody ${pct(t10)}${custodyNote}`, HOLDERS,
        { top1ExCustodyPct: t1, top10ExCustodyPct: t10, top10RawPct: holders.top10Pct, custodyExcluded: holders.custodyCount, holdersLastUpdatedAt: holders.lastUpdatedAt });
    } else if (t1 !== null && t1 >= 20) {
      add("holder concentration", "warn", 15,
        `largest non-custody holder owns ${pct(t1)}; top-10 ex-custody ${pct(t10)}${custodyNote}`, HOLDERS,
        { top1ExCustodyPct: t1, top10ExCustodyPct: t10, top10RawPct: holders.top10Pct, custodyExcluded: holders.custodyCount, holdersLastUpdatedAt: holders.lastUpdatedAt });
    } else if (t10 !== null && t10 >= 80) {
      add("holder concentration", "warn", 10,
        `top-10 ex-custody hold ${pct(t10)} (largest ${pct(t1)})${custodyNote}`, HOLDERS,
        { top1ExCustodyPct: t1, top10ExCustodyPct: t10, top10RawPct: holders.top10Pct, custodyExcluded: holders.custodyCount });
    } else {
      add("holder concentration", "pass", 0,
        `largest non-custody holder ${pct(t1)}; top-10 ex-custody ${pct(t10)}${custodyNote}`, HOLDERS);
    }
  }
  if (token.holderCount === null) {
    add("holder count", "unknown", 5, "holders.count not reported", INFO);
  } else if (token.holderCount < 50) {
    add("holder count", "warn", 10, `only ${token.holderCount} holders`, INFO);
  } else if (token.holderCount < 200) {
    add("holder count", "warn", 5, `${token.holderCount} holders`, INFO);
  } else {
    add("holder count", "pass", 0, `${token.holderCount} holders`, INFO);
  }
  if (token.developerHoldingPct !== null && token.developerHoldingPct >= 10) {
    add("developer holding", "warn", 10,
      `developer holds ${pct(token.developerHoldingPct)}`, INFO);
  } else if (token.developerHoldingPct !== null) {
    add("developer holding", "pass", 0,
      `developer holds ${pct(token.developerHoldingPct)}`, INFO);
  }

  // --- Pool economics (when DD runs in a radar-pool context) ---
  if (pool) {
    if (pool.reserveUsd === null) {
      add("liquidity", "warn", 15, "no liquidity reserve reported for this pool", MEGA);
    } else if (pool.reserveUsd < 1000) {
      add("liquidity", "fail", 20, `liquidity reserve only ${usd(pool.reserveUsd)}`, MEGA);
    } else if (pool.reserveUsd < 10000) {
      add("liquidity", "warn", 10, `liquidity reserve ${usd(pool.reserveUsd)}`, MEGA);
    } else {
      add("liquidity", "pass", 0, `liquidity reserve ${usd(pool.reserveUsd)}`, MEGA);
    }
    if (pool.fdvUsd !== null && pool.reserveUsd !== null && pool.fdvUsd > 0) {
      const ratio = pool.reserveUsd / pool.fdvUsd;
      if (ratio < 0.02) {
        add("liquidity / FDV", "warn", 10,
          `reserve is ${(ratio * 100).toFixed(2)}% of FDV ${usd(pool.fdvUsd)} — exit depth is thin vs valuation`, MEGA);
      } else {
        add("liquidity / FDV", "pass", 0,
          `reserve is ${(ratio * 100).toFixed(2)}% of FDV ${usd(pool.fdvUsd)}`, MEGA);
      }
    } else if (pool.fdvUsd !== null) {
      add("FDV", pool.fdvUsd < 5000 ? "warn" : "pass", pool.fdvUsd < 5000 ? 5 : 0,
        `FDV ${usd(pool.fdvUsd)}`, MEGA);
    }
    if (pool.ageMinutes !== null) {
      const age = pool.ageMinutes < 60
        ? `${pool.ageMinutes.toFixed(0)} minutes`
        : `${(pool.ageMinutes / 60).toFixed(1)} hours`;
      add("pool age", pool.ageMinutes < 30 ? "warn" : "pass",
        pool.ageMinutes < 30 ? 10 : 0, `pool created ${pool.createdAt} (${age} old)`, MEGA);
    }
    const traders = pool.uniqueTradersH1;
    if (traders !== null) {
      add("trading activity", traders < 10 ? "warn" : "pass", traders < 10 ? 5 : 0,
        `${traders} unique traders in the last hour (buys ${pool.buysH1 ?? "?"}, sells ${pool.sellsH1 ?? "?"})`, MEGA);
    }
  }

  // --- Wash trading (recent-trades forensics) ---
  washFindings(wash, add, TRADES);

  // --- Holder trend + profit extraction (Analyst endpoints) ---
  holderTrendFindings(chart, add, CHART);
  topTraderFindings(topTraders, add, TOP_TRADERS);

  // --- Exit liquidity (Jupiter quote) + price path (OHLCV) ---
  if (exit !== undefined) {
    for (const row of exitFindings(exit))
      add("exit liquidity (Jupiter)", row.verdict, row.points, row.evidence,
        JUPITER, exit ? { spotPriceUsd: exit.spotPriceUsd, quotes: exit.quotes } : null);
  }
  if (ohlcv !== undefined) ohlcvFinding(ohlcv, add, OHLCV);

  // --- Identity / reputation context ---
  if (token.gtScore !== null) {
    add("GT score", token.gtScore < 30 ? "warn" : "pass", token.gtScore < 30 ? 5 : 0,
      `gt_score ${token.gtScore.toFixed(1)}/100${token.gtVerified ? ", gt_verified=true" : ", not GT-verified"}`, INFO);
  }
  const socials = [token.hasWebsite && "website", token.hasTwitter && "twitter",
    token.hasTelegram && "telegram"].filter(Boolean);
  add("public footprint", socials.length ? "pass" : "warn", socials.length ? 0 : 5,
    socials.length ? `listed: ${socials.join(", ")}` : "no website / twitter / telegram listed", INFO);

  const score = Math.min(100, findings.reduce((s, f) => s + f.points, 0));
  const light = score >= 60 ? "red" : score >= 35 ? "yellow" : "green";
  const verdict =
    light === "red" ? "stay away unless you can refute the red findings below"
    : light === "yellow" ? "proceed only with eyes open — unresolved risks below"
    : "no structural red flags found in the cited data (not a safety guarantee)";
  return { score, light, verdict, findings };
}

export async function diligenceForToken(cg, address, { pool = null, network = "solana" } = {}) {
  const fetchedAt = new Date().toISOString();
  const [infoRaw, holdersRaw, tradesRaw, chartRaw, tradersRaw, rpc] =
    await Promise.all([
      cg.tokenInfo({ network, address }),
      cg.tokenTopHolders({ network, address }),
      // Trades feed wash forensics; a failure there must not sink the memo —
      // it becomes an explicit "unknown" finding instead.
      cg.tokenTrades({ network, address }).catch(() => null),
      cg.tokenHoldersChart({ network, address }).catch(() => null),
      cg.tokenTopTraders({ network, address }).catch(() => null),
      // Dual-source authority check straight from the mint account.
      // RPC failure degrades to an explicit unknown, never a silent pass.
      fetchMintAuthorities(address).catch(() => null),
    ]);
  const token = normalizeTokenInfo(infoRaw);
  const holders = normalizeTopHolders(holdersRaw);
  const wash = tradesRaw
    ? analyzeWashTrading(normalizeTrades(tradesRaw),
        { poolReserveUsd: pool?.reserveUsd ?? null })
    : null;
  const chart = chartRaw ? normalizeHoldersChart(chartRaw) : null;
  const topTraders = tradersRaw ? normalizeTopTraders(tradersRaw) : null;
  // Deepest pool context for OHLCV + exit simulation. Radar DD already
  // carries it; address-only DD resolves it via token pools (1 extra call).
  let poolCtx = pool;
  if (!poolCtx?.poolAddress || poolCtx.priceUsd == null) {
    try {
      const poolsRaw = await cg.tokenPools({ network, address });
      const deepest = (poolsRaw.data ?? [])
        .map((raw) => {
          const a = raw.attributes ?? {};
          return { poolAddress: a.address ?? null, name: a.name ?? null,
            reserveUsd: num(a.reserve_in_usd),
            priceUsd: num(a.token_price_usd) ?? num(a.base_token_price_usd),
            fdvUsd: num(a.fdv_usd) };
        })
        .sort((x, y) => (y.reserveUsd ?? -1) - (x.reserveUsd ?? -1))[0] ?? null;
      if (deepest) poolCtx = { ...deepest, ...poolCtx,
        poolAddress: poolCtx?.poolAddress ?? deepest.poolAddress,
        priceUsd: poolCtx?.priceUsd ?? deepest.priceUsd,
        reserveUsd: poolCtx?.reserveUsd ?? deepest.reserveUsd };
    } catch { /* pool context stays as-is; exit/ohlcv degrade to unknown */ }
  }
  const [ohlcv, exit] = await Promise.all([
    poolCtx?.poolAddress
      ? cg.poolOhlcv({ network, address: poolCtx.poolAddress })
          .then(normalizeOhlcv).catch(() => null)
      : Promise.resolve(null),
    // Jupiter quote only — never a transaction. Spot from CoinGecko pool.
    simulateExit({ mint: address, decimals: token.decimals,
      spotPriceUsd: poolCtx?.priceUsd ?? null }).catch(() => null),
  ]);
  const assessment = assessDiligence(
    { token, holders, pool, wash, rpc, chart, topTraders, exit, ohlcv });
  return {
    fetchedAt, network, address, token, holders, pool, wash,
    rpc, chart, topTraders, exit, ohlcv,
    deepestPool: poolCtx?.poolAddress ?? null,
    authorityCrossCheck: compareAuthorities(token, rpc).status,
    ...assessment,
    apiCalls: cg.calls,
    attribution: "Data by CoinGecko API",
  };
}

const ICON = { pass: "✅", warn: "⚠️", fail: "🔴", unknown: "❔" };

export function renderMemo(dd) {
  const t = dd.token;
  const dot = dd.light === "red" ? "🔴" : dd.light === "yellow" ? "🟡" : "🟢";
  const lines = [
    `# DD memo — ${t.name ?? "?"} (${t.symbol ?? "?"})`,
    ``,
    `${dot} **Risk score ${dd.score}/100** — ${dd.verdict}.`,
    ``,
    `- Token: \`${dd.address}\` (network: ${dd.network})`,
    dd.pool
      ? `- Pool: ${dd.pool.name ?? "?"} \`${dd.pool.poolAddress}\` on ${dd.pool.dex ?? "?"} (created ${dd.pool.createdAt ?? "?"})`
      : `- Pool: address-only diligence (no radar pool context)`,
    `- Fetched: ${dd.fetchedAt} · ${dd.apiCalls} CoinGecko API call(s) so far this run`,
    `- **Data by CoinGecko API** — every finding below cites its endpoint and raw value.`,
    ``,
    `## Findings`,
    ``,
    `| | Check | Points | Evidence | Source |`,
    `|---|---|---|---|---|`,
    ...dd.findings.map((f) =>
      `| ${ICON[f.verdict]} | ${f.check} | +${f.points} | ${f.evidence} | \`${f.source}\` |`),
    ``,
    `## Holder snapshot`,
    ``,
    dd.holders.holders.length
      ? [
          `Top holders as of ${dd.holders.lastUpdatedAt ?? "unknown"} ` +
            `(source: \`GET /onchain/networks/solana/tokens/{address}/top_holders\`):`,
          ``,
          ...dd.holders.holders.slice(0, 10).map((h) =>
            `- #${h.rank} \`${h.address}\`${h.label ? ` (${h.label})` : ""} — ${pct(h.percentage)}`),
        ].join("\n")
      : `No top-holder rows returned yet (source: \`GET /onchain/networks/solana/tokens/{address}/top_holders\`).`,
    ``,
    `## Wash-trading forensics`,
    ``,
    dd.wash && dd.wash.sampleTrades
      ? `Last ${dd.wash.sampleTrades} trades (${dd.wash.oldestTradeAt ?? "?"} → ` +
        `${dd.wash.newestTradeAt ?? "?"}): ${dd.wash.uniqueWallets} unique wallets, ` +
        `volume ${usd(dd.wash.totalVolumeUsd)}, both-sides wallets ` +
        `${dd.wash.bothSidesWallets}, round-trip volume share ` +
        `${dd.wash.pingPongSharePct?.toFixed(1) ?? "—"}%, top-wallet share ` +
        `${dd.wash.topWalletSharePct?.toFixed(1) ?? "—"}%, anomalous ` +
        `${dd.wash.anomalousTrades} (source: ` +
        `\`GET /onchain/networks/solana/tokens/{address}/trades\`). ` +
        `Wash findings above are capped at +${WASH_CAP} points total.`
      : `No recent trades returned (source: ` +
        `\`GET /onchain/networks/solana/tokens/{address}/trades\`) — ` +
        `flow authenticity unverified, scored as unknown.`,
    ``,
    `## Authority cross-check (dual source)`,
    ``,
    dd.rpc?.isMint
      ? `Solana mint account (${dd.rpc.program}, slot ${dd.rpc.slot ?? "?"}): ` +
        `mint authority ${dd.rpc.mintAuthority ?? "none"}, freeze authority ` +
        `${dd.rpc.freezeAuthority ?? "none"}` +
        (dd.rpc.extensions?.length
          ? `, Token-2022 extensions: ${dd.rpc.extensions.join(", ")}` : "") +
        `. CoinGecko-vs-chain verdict: **${dd.authorityCrossCheck}** ` +
        `(sources: \`GET /onchain/networks/solana/tokens/{address}/info\` vs ` +
        `Solana JSON-RPC \`getAccountInfo\`).`
      : `Solana RPC mint read unavailable this run — authority fields rest on ` +
        `CoinGecko alone (source: Solana JSON-RPC \`getAccountInfo\`).`,
    ``,
    `## Holder trend & top traders`,
    ``,
    dd.chart?.points?.length
      ? `Holders ${dd.chart.first.count} (${dd.chart.first.at}) -> peak ` +
        `${dd.chart.peak.count} (${dd.chart.peak.at}) -> ${dd.chart.latest.count} ` +
        `(${dd.chart.latest.at}) across ${dd.chart.points.length} snapshots ` +
        `(source: \`GET /onchain/networks/solana/tokens/{address}/holders_chart\`).`
      : `No holders_chart snapshots returned (source: ` +
        `\`GET /onchain/networks/solana/tokens/{address}/holders_chart\`).`,
    dd.topTraders?.traders?.length
      ? `Top-${dd.topTraders.traders.length} traders: total realized PnL ` +
        `${usd(dd.topTraders.totalRealizedPnlUsd)}` +
        (dd.topTraders.topTrader
          ? `, top wallet ${usd(dd.topTraders.topTrader.realizedPnlUsd)} ` +
            `(${dd.topTraders.topShareOfRealizedPct?.toFixed(1) ?? "—"}% of realized)` : "") +
        `, ${dd.topTraders.sellOnlyCount} sell-only wallet(s) ` +
        `(source: \`GET /onchain/networks/solana/tokens/{address}/top_traders\`).`
      : `No top_traders rows returned (source: ` +
        `\`GET /onchain/networks/solana/tokens/{address}/top_traders\`).`,
    ``,
    `## Exit liquidity (Jupiter quote simulation)`,
    ``,
    dd.exit?.quotes?.length
      ? dd.exit.quotes.map((q) => q.status === "ok"
          ? `- Sell $${q.usdIn} worth at spot $${dd.exit.spotPriceUsd} → ` +
            `$${q.outUsd.toFixed(2)} USDC (exit cost ${q.exitCostPct.toFixed(2)}% vs spot` +
            `${q.routeLabels.length ? `, route ${q.routeLabels.join(" → ")}` : ""})`
          : `- Sell $${q.usdIn} worth: ${q.status} — ${q.reason}`).join("\n") +
        `\n\nQuote only, no transaction built or signed (source: ` +
        `\`GET https://lite-api.jup.ag/swap/v1/quote\`, public/keyless; ` +
        `spot price from CoinGecko pool data).`
      : `Exit simulation unavailable this run (source: Jupiter quote API).`,
    ``,
    `## Price path (OHLCV)`,
    ``,
    dd.ohlcv?.candles?.length
      ? `${dd.ohlcv.candles.length} x 5m candles on deepest pool ` +
        `\`${dd.deepestPool ?? "?"}\`: close ${dd.ohlcv.changePct >= 0 ? "+" : ""}` +
        `${dd.ohlcv.changePct?.toFixed(1)}% over window, worst peak-to-trough ` +
        `-${dd.ohlcv.maxDrawdownPct.toFixed(1)}%, ` +
        `volume ${usd(dd.ohlcv.totalVolumeUsd)} (source: ` +
        `\`GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5\`).`
      : `No OHLCV candles returned (source: ` +
        `\`GET /onchain/networks/solana/pools/{pool}/ohlcv/minute\`).`,
    ``,
    `> PoolScout is a risk-screening agent, not financial advice. ` +
      `A green light means no structural red flags in the cited data — new Solana pools can still go to zero.`,
    ``,
  ];
  return lines.join("\n");
}
