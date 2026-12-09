// PoolScout — wallet report (Analyst-exclusive balances + PnL endpoints).
//
// After a read-only Phantom connect (address only, never a signature) the
// agent shows what the wallet actually holds and what it has made/lost,
// every figure citing the CoinGecko endpoint it came from. The same report
// works for any pasted Solana address — it is public onchain data.

const num = (v) => (v === null || v === undefined ? null : Number(v));

export const BALANCES_SOURCE = "GET /onchain/wallets/{address}/balances?networks=solana";
export const PNL_SOURCE = "GET /onchain/wallets/{address}/pnl?networks=solana";

export function normalizeBalances(raw) {
  const a = raw?.data?.attributes ?? {};
  const holdings = (a.balances ?? [])
    .map((b) => ({
      address: b.address ?? null,
      name: b.name ?? null,
      symbol: b.symbol ?? null,
      tokenType: b.token_type ?? null,
      balance: num(b.balance),
      priceUsd: num(b.price_usd),
      valueUsd: num(b.value_usd),
      priceChangeH24Pct: num(b.h24_price_change_percentage),
      poolReserveUsd: num(b.total_reserve_in_usd),
      source: BALANCES_SOURCE,
    }))
    .sort((x, y) => (y.valueUsd ?? 0) - (x.valueUsd ?? 0));
  return {
    totalValueUsd: num(a.total_value_usd),
    totalHoldings: a.total_holdings ?? holdings.length,
    lastUpdatedAt: a.networks?.[0]?.last_updated_at ?? null,
    holdings,
  };
}

export function normalizePnl(raw) {
  const a = raw?.data?.attributes ?? {};
  const tokenStats = (a.token_stats ?? [])
    .map((t) => ({
      address: t.address ?? null,
      name: t.name ?? null,
      symbol: t.symbol ?? null,
      realizedPnlUsd: num(t.realized_pnl_usd),
      unrealizedPnlUsd: num(t.unrealized_pnl_usd),
      averageBuyPriceUsd: num(t.average_buy_price_usd),
      averageSellPriceUsd: num(t.average_sell_price_usd),
      buyCount: t.total_buy_count ?? null,
      sellCount: t.total_sell_count ?? null,
      totalBuyUsd: num(t.total_buy_usd),
      totalSellUsd: num(t.total_sell_usd),
      source: PNL_SOURCE,
    }))
    .sort((x, y) =>
      Math.abs(y.realizedPnlUsd ?? 0) - Math.abs(x.realizedPnlUsd ?? 0));
  return {
    totalRealizedPnlUsd: num(a.total_realized_pnl_usd),
    totalUnrealizedPnlUsd: num(a.total_unrealized_pnl_usd),
    totalTokensTraded: a.total_tokens ?? tokenStats.length,
    tokenStats,
  };
}

export async function walletReport(cg, address) {
  const [balancesRaw, pnlRaw] = await Promise.all([
    cg.walletBalances({ address }),
    cg.walletPnl({ address }),
  ]);
  return {
    address,
    fetchedAt: new Date().toISOString(),
    balances: normalizeBalances(balancesRaw),
    pnl: normalizePnl(pnlRaw),
    apiCalls: cg.calls,
    attribution: "Data by CoinGecko API",
    note: "Read-only public onchain data. PoolScout never signs or trades.",
  };
}

const usd = (v) =>
  v === null || Number.isNaN(v) ? "not reported"
    : `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US",
        { maximumFractionDigits: 2 })}`;

export function renderWalletReport(report) {
  const b = report.balances;
  const p = report.pnl;
  const lines = [
    `Wallet ${report.address} · fetched ${report.fetchedAt} · Data by CoinGecko API`,
    `Holdings value ${usd(b.totalValueUsd)} across ${b.totalHoldings} token(s)` +
      ` (source: ${BALANCES_SOURCE})`,
    `Realized PnL ${usd(p.totalRealizedPnlUsd)} · unrealized ${usd(p.totalUnrealizedPnlUsd)}` +
      ` · ${p.totalTokensTraded} token(s) traded (source: ${PNL_SOURCE})`,
    "",
    "Top holdings:",
    ...(b.holdings.length
      ? b.holdings.slice(0, 10).map((h) =>
          `  ${h.symbol ?? "?"}  ${h.balance ?? "—"}  value ${usd(h.valueUsd)}` +
          `  price ${usd(h.priceUsd)}  24h ${h.priceChangeH24Pct?.toFixed(2) ?? "—"}%`)
      : ["  (empty wallet — no holdings reported)"]),
    "",
    "PnL by token (largest |realized| first):",
    ...(p.tokenStats.length
      ? p.tokenStats.slice(0, 10).map((t) =>
          `  ${t.symbol ?? "?"}  realized ${usd(t.realizedPnlUsd)}` +
          `  buys ${t.buyCount ?? "—"} (${usd(t.totalBuyUsd)})` +
          `  sells ${t.sellCount ?? "—"} (${usd(t.totalSellUsd)})`)
      : ["  (no trades reported for this wallet)"]),
  ];
  return lines.join("\n");
}
