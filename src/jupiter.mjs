// PoolScout — Jupiter exit-liquidity simulation (S4).
// "If I had to sell right now, what would I actually get?" Spot price from
// CoinGecko says what a token is quoted at; a Jupiter quote says what a
// real sell of $100 / $1,000 would return after price impact and routing.
// A token can look fine on every structural check and still be a trap if
// there is no route out, or the exit eats 40% — that is exactly the gap
// this closes. Jupiter's lite quote API is public and keyless; PoolScout
// only ever requests quotes, it never builds or signs a transaction.

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
export const EXIT_SIZES_USD = [100, 1000];

const num = (v) => (v === null || v === undefined ? null : Number(v));

// One quote: sell `usdIn` worth of `mint` (at CoinGecko spot `spotPriceUsd`)
// into USDC. Returns the realized USD out and the total exit cost vs spot
// (price impact + fees + route inefficiency, as one honest number).
export async function jupiterExitQuote({ mint, decimals, spotPriceUsd, usdIn,
  fetchImpl = fetch } = {}) {
  if (!mint || decimals === null || decimals === undefined ||
      !spotPriceUsd || spotPriceUsd <= 0)
    return { usdIn, status: "unknown",
      reason: "missing mint/decimals/spot price — exit cannot be simulated" };
  const tokensIn = usdIn / spotPriceUsd;
  const amountRaw = BigInt(Math.max(1, Math.floor(tokensIn * 10 ** decimals)));
  const url = `${QUOTE_URL}?inputMint=${mint}&outputMint=${USDC_MINT}` +
    `&amount=${amountRaw}&slippageBps=50`;
  let res;
  try {
    res = await fetchImpl(url, { headers: { accept: "application/json" } });
  } catch (e) {
    return { usdIn, status: "unknown", reason: `Jupiter quote request failed: ${e.message}` };
  }
  if (!res.ok) {
    // Jupiter answers 400 with an error code when no route exists — for a
    // fresh pool that is itself the finding, not a transport failure.
    const body = await res.text().catch(() => "");
    const noRoute = /NO_ROUTES_FOUND|no routes/i.test(body);
    return { usdIn, status: noRoute ? "no-route" : "unknown",
      reason: noRoute
        ? "Jupiter found NO route to sell this token into USDC"
        : `Jupiter quote HTTP ${res.status}` };
  }
  const q = await res.json();
  const outUsd = num(q.outAmount) !== null ? num(q.outAmount) / 1e6 : null;
  if (outUsd === null)
    return { usdIn, status: "unknown", reason: "Jupiter quote carried no outAmount" };
  return {
    usdIn,
    status: "ok",
    tokensIn,
    outUsd,
    // Total exit cost vs selling at spot: the number a holder feels.
    exitCostPct: (1 - outUsd / usdIn) * 100,
    priceImpactPct: num(q.priceImpactPct),
    routeLabels: (q.routePlan ?? [])
      .map((r) => r.swapInfo?.label).filter(Boolean),
    contextSlot: q.contextSlot ?? null,
  };
}

export async function simulateExit({ mint, decimals, spotPriceUsd,
  sizesUsd = EXIT_SIZES_USD, fetchImpl = fetch } = {}) {
  const quotes = [];
  for (const usdIn of sizesUsd)
    quotes.push(await jupiterExitQuote(
      { mint, decimals, spotPriceUsd, usdIn, fetchImpl }));
  return {
    mint, spotPriceUsd, quotes,
    source: "GET https://lite-api.jup.ag/swap/v1/quote (public, keyless; quote only, no transaction)",
  };
}

// Pure scoring over simulateExit() output, exported for unit tests.
// Returns finding rows {verdict, points, evidence} for the DD memo.
export function exitFindings(exit) {
  if (!exit || !exit.quotes?.length)
    return [{ verdict: "unknown", points: 5,
      evidence: "exit simulation not run — sellability at size unverified" }];
  const rows = [];
  for (const q of exit.quotes) {
    const size = `$${q.usdIn}`;
    if (q.status === "no-route") {
      rows.push({ verdict: "fail", points: q.usdIn <= 100 ? 20 : 10,
        evidence: `selling ${size} worth: ${q.reason} — quoted price may be unexit-able` });
    } else if (q.status !== "ok") {
      rows.push({ verdict: "unknown", points: 5,
        evidence: `selling ${size} worth: ${q.reason}` });
    } else {
      const cost = q.exitCostPct;
      const route = q.routeLabels.length ? ` via ${q.routeLabels.join(" → ")}` : "";
      const base = `selling ${size} worth at spot $${exit.spotPriceUsd} returns ` +
        `$${q.outUsd.toFixed(2)} USDC${route} — exit cost ${cost.toFixed(2)}% vs spot` +
        (cost < 0 ? " (negative: CoinGecko spot lags the live route price)" : "") +
        (q.priceImpactPct !== null ? ` (Jupiter priceImpactPct ${q.priceImpactPct}%)` : "");
      if (cost >= 25) rows.push({ verdict: "fail", points: q.usdIn <= 100 ? 15 : 10, evidence: base });
      else if (cost >= 10) rows.push({ verdict: "warn", points: q.usdIn <= 100 ? 10 : 5, evidence: base });
      else if (cost >= 3) rows.push({ verdict: "warn", points: 5, evidence: base });
      else rows.push({ verdict: "pass", points: 0, evidence: base });
    }
  }
  return rows;
}
