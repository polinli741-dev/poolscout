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

// pool: a normalized radar pool (src/radar.mjs) or null for address-only DD.
export function assessDiligence({ token, holders, pool = null }) {
  const findings = [];
  const add = (check, verdict, points, evidence, source) =>
    findings.push({ check, verdict, points, evidence, source });
  const INFO = "GET /onchain/networks/solana/tokens/{address}/info";
  const HOLDERS = "GET /onchain/networks/solana/tokens/{address}/top_holders";
  const MEGA = "GET /onchain/pools/megafilter?networks=solana";

  // --- Authorities: can supply be inflated / wallets frozen? ---
  if (token.mintAuthority) {
    add("mint authority", "fail", 25,
      `mint authority still held by ${token.mintAuthority} — supply can be inflated`, INFO);
  } else {
    add("mint authority", "pass", 0,
      "no mint authority reported (mint_authority null or 'no')", INFO);
  }
  if (token.freezeAuthority) {
    add("freeze authority", "fail", 20,
      `freeze authority still held by ${token.freezeAuthority} — holder wallets can be frozen`, INFO);
  } else {
    add("freeze authority", "pass", 0,
      "no freeze authority reported (freeze_authority null or 'no')", INFO);
  }
  if (token.isHoneypot === true || token.isHoneypot === "yes") {
    add("honeypot", "fail", 40, `is_honeypot=${token.isHoneypot}`, INFO);
  } else if (token.isHoneypot === false || token.isHoneypot === "no") {
    add("honeypot", "pass", 0, `is_honeypot=${token.isHoneypot}`, INFO);
  } else {
    add("honeypot", "unknown", 5,
      `is_honeypot=${token.isHoneypot ?? "not reported"} — sellability not verified`, INFO);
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
        `largest non-custody holder owns ${pct(t1)}; top-10 ex-custody ${pct(t10)}${custodyNote}`, HOLDERS);
    } else if (t1 !== null && t1 >= 20) {
      add("holder concentration", "warn", 15,
        `largest non-custody holder owns ${pct(t1)}; top-10 ex-custody ${pct(t10)}${custodyNote}`, HOLDERS);
    } else if (t10 !== null && t10 >= 80) {
      add("holder concentration", "warn", 10,
        `top-10 ex-custody hold ${pct(t10)} (largest ${pct(t1)})${custodyNote}`, HOLDERS);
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
  const [infoRaw, holdersRaw] = await Promise.all([
    cg.tokenInfo({ network, address }),
    cg.tokenTopHolders({ network, address }),
  ]);
  const token = normalizeTokenInfo(infoRaw);
  const holders = normalizeTopHolders(holdersRaw);
  const assessment = assessDiligence({ token, holders, pool });
  return {
    fetchedAt, network, address, token, holders, pool,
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
    `> PoolScout is a risk-screening agent, not financial advice. ` +
      `A green light means no structural red flags in the cited data — new Solana pools can still go to zero.`,
    ``,
  ];
  return lines.join("\n");
}
