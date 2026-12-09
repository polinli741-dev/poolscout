// PoolScout — new-pool radar.
// Polls the CoinGecko onchain megafilter for the newest Solana pools,
// normalizes them, applies a first-pass risk score, and snapshots the scan
// so later stages (due diligence, sentinel, daily brief) can diff over time.
// No webhooks: the agent polls on an interval, with a small call budget.

const num = (v) => (v === null || v === undefined ? null : Number(v));

export function normalizePool(raw, now = Date.now()) {
  const a = raw.attributes ?? {};
  const createdAt = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
  const txns = a.transactions?.h1 ?? {};
  const strip = (id) => (id ? id.replace(/^solana_/, "") : null);
  return {
    poolAddress: a.address ?? strip(raw.id),
    name: a.name ?? null,
    baseToken: strip(raw.relationships?.base_token?.data?.id),
    quoteToken: strip(raw.relationships?.quote_token?.data?.id),
    dex: raw.relationships?.dex?.data?.id ?? null,
    createdAt: a.pool_created_at ?? null,
    ageMinutes: createdAt ? Math.max(0, (now - createdAt) / 60000) : null,
    priceUsd: num(a.base_token_price_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    reserveUsd: num(a.reserve_in_usd),
    volumeH1Usd: num(a.volume_usd?.h1),
    volumeH24Usd: num(a.volume_usd?.h24),
    priceChangeH1Pct: num(a.price_change_percentage?.h1),
    buysH1: txns.buys ?? null,
    sellsH1: txns.sells ?? null,
    buyersH1: txns.buyers ?? null,
    sellersH1: txns.sellers ?? null,
    uniqueTradersH1: txns.unique_traders ?? null,
    source: "CoinGecko onchain megafilter (network=solana)",
  };
}

// First-pass risk score, 0 (looks calm) .. 100 (stay away).
// Deliberately transparent: every point comes from a named signal so the
// due-diligence memo can cite it. Deep checks (mint/freeze authority,
// holder concentration) land in the diligence stage.
export function scorePool(p) {
  const signals = [];
  let score = 0;
  const add = (points, reason) => {
    score += points;
    signals.push({ points, reason });
  };

  if (p.ageMinutes !== null && p.ageMinutes < 5) add(20, "pool younger than 5 minutes");
  else if (p.ageMinutes !== null && p.ageMinutes < 30) add(10, "pool younger than 30 minutes");

  if (p.reserveUsd === null) add(15, "no reported liquidity reserve");
  else if (p.reserveUsd < 1000) add(25, `thin liquidity ($${Math.round(p.reserveUsd)})`);
  else if (p.reserveUsd < 10000) add(10, `modest liquidity ($${Math.round(p.reserveUsd)})`);

  if (p.fdvUsd !== null && p.fdvUsd < 5000) add(10, `tiny FDV ($${Math.round(p.fdvUsd)})`);

  const traders = p.uniqueTradersH1 ?? 0;
  if (traders === 0) add(20, "no unique traders in the last hour");
  else if (traders < 10) add(10, `only ${traders} unique traders in the last hour`);

  if (p.buysH1 !== null && p.sellsH1 !== null && p.buysH1 + p.sellsH1 >= 20) {
    const sellShare = p.sellsH1 / (p.buysH1 + p.sellsH1);
    if (sellShare > 0.65) add(15, `sell-heavy flow (${Math.round(sellShare * 100)}% sells)`);
  }

  if (p.priceChangeH1Pct !== null && Math.abs(p.priceChangeH1Pct) > 100) {
    add(10, `violent 1h move (${p.priceChangeH1Pct.toFixed(0)}%)`);
  }

  score = Math.min(100, score);
  const light = score >= 60 ? "red" : score >= 35 ? "yellow" : "green";
  return { score, light, signals };
}

export async function scanNewPools(cg, { pages = 2, network = "solana" } = {}) {
  const now = Date.now();
  const pools = [];
  for (let page = 1; page <= pages; page += 1) {
    const res = await cg.megafilterPools({ network, page });
    for (const raw of res.data ?? []) {
      const pool = normalizePool(raw, now);
      pools.push({ ...pool, ...scorePool(pool) });
    }
  }
  pools.sort((a, b) => (a.ageMinutes ?? 1e9) - (b.ageMinutes ?? 1e9));
  return {
    scannedAt: new Date(now).toISOString(),
    network,
    poolCount: pools.length,
    apiCalls: cg.calls,
    pools,
    attribution: "Data by CoinGecko API",
  };
}
