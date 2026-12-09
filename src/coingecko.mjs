// PoolScout — CoinGecko API client.
// Reads the API key from the environment (loaded from .env by the CLI).
// The key is never printed, logged, or written to disk by this module.

const DEFAULT_BASE = "https://pro-api.coingecko.com/api/v3";

export function loadEnv(envPath) {
  // Minimal .env loader: KEY=VALUE lines, no interpolation, no export prefix.
  // Existing process.env values win.
  return import("node:fs").then(({ readFileSync, existsSync }) => {
    if (!existsSync(envPath)) return;
    for (const line of readFileSync(envPath, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (!(key in process.env)) process.env[key] = value;
    }
  });
}

export class CoinGecko {
  constructor({ apiKey, baseUrl } = {}) {
    this.apiKey = apiKey ?? process.env.COINGECKO_API_KEY;
    this.baseUrl = (baseUrl ?? process.env.COINGECKO_BASE_URL ?? DEFAULT_BASE)
      .replace(/\/$/, "");
    if (!this.apiKey) {
      throw new Error(
        "COINGECKO_API_KEY is not set. Copy .env.example to .env and add your key.",
      );
    }
    this.calls = 0;
  }

  async get(path, params = {}) {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    this.calls += 1;
    const res = await fetch(url, {
      headers: {
        "x-cg-pro-api-key": this.apiKey,
        accept: "application/json",
      },
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      throw new Error(`CoinGecko ${path} -> HTTP ${res.status}: ${body}`);
    }
    return res.json();
  }

  // Analyst-exclusive onchain megafilter: screen pools across networks with
  // server-side filters (creation time, liquidity, volume, ...).
  megafilterPools({ network = "solana", sort = "pool_created_at_desc", page = 1, ...filters } = {}) {
    return this.get("/onchain/pools/megafilter", {
      networks: network,
      sort,
      page,
      ...filters,
    });
  }

  newPools({ network = "solana", page = 1 } = {}) {
    return this.get(`/onchain/networks/${network}/new_pools`, { page });
  }

  tokenInfo({ network = "solana", address }) {
    return this.get(`/onchain/networks/${network}/tokens/${address}/info`);
  }

  tokenTopHolders({ network = "solana", address }) {
    return this.get(`/onchain/networks/${network}/tokens/${address}/top_holders`);
  }

  // All pools trading a token (sentinel picks the deepest for price/liquidity).
  tokenPools({ network = "solana", address, page = 1 }) {
    return this.get(`/onchain/networks/${network}/tokens/${address}/pools`, { page });
  }

  poolByAddress({ network = "solana", address }) {
    return this.get(`/onchain/networks/${network}/pools/${address}`);
  }

  // Analyst-exclusive wallet endpoints: current holdings with USD values,
  // and realized/unrealized PnL per token. Read-only public chain data —
  // PoolScout never asks for a signature or a transaction.
  walletBalances({ address, network = "solana" }) {
    return this.get(`/onchain/wallets/${address}/balances`, { networks: network });
  }

  walletPnl({ address, network = "solana" }) {
    return this.get(`/onchain/wallets/${address}/pnl`, { networks: network });
  }

  // Recent trades for a token (newest first): the wash-trading forensics
  // feed. Each row carries the trader wallet, side, USD volume and
  // CoinGecko's own is_anomalous flag.
  tokenTrades({ network = "solana", address }) {
    return this.get(`/onchain/networks/${network}/tokens/${address}/trades`);
  }

  // Analyst-exclusive: holder-count time series (trend, not snapshot) and
  // the most profitable wallets on a token (smart-money / insider-exit
  // signal). Both feed the DD memo.
  tokenHoldersChart({ network = "solana", address }) {
    return this.get(`/onchain/networks/${network}/tokens/${address}/holders_chart`);
  }

  tokenTopTraders({ network = "solana", address }) {
    return this.get(`/onchain/networks/${network}/tokens/${address}/top_traders`);
  }

  // Analyst-exclusive liquidity add/remove events for one pool: who pulled
  // liquidity, when, and how much. The sentinel's rug-pull early warning.
  // Note: some DEXes are not tracked and return HTTP 400 — callers must
  // treat that as "not tracked", not as an error worth crashing on.
  poolLiquidityEvents({ network = "solana", address }) {
    return this.get(`/onchain/networks/${network}/pools/${address}/liquidity_events`);
  }

  // OHLCV candles for one pool (newest first): [ts, open, high, low,
  // close, volumeUsd] rows. Feeds the DD sparkline + volatility finding.
  poolOhlcv({ network = "solana", address, timeframe = "minute",
    aggregate = 5, limit = 48 }) {
    return this.get(
      `/onchain/networks/${network}/pools/${address}/ohlcv/${timeframe}`,
      { aggregate, limit });
  }
}
