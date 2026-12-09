# PoolScout — Solana New-Pool Due Diligence & Holdings Sentinel

**Data by CoinGecko API**

Solana launches thousands of new pools a day, and most of them are traps.
PoolScout is an autonomous agent that watches every new Solana pool, scores
its risk with named, citable signals, writes a due-diligence memo for any
token you paste in, and stands guard over your watchlist — alerting you when
liquidity drains or holder concentration spikes. Every number it shows you
carries its source.

> Built for the CoinGecko × Superteam **Long Tail** hackathon (AI Agents track).

## Status

Day 1 (2026-12-09): repository skeleton + live new-pool radar.
Due-diligence pipeline, sentinel, and web UI land over the following days.

## Quick start

Requirements: Node.js ≥ 20. No npm dependencies.

```sh
git clone <this-repo>
cd poolscout
cp .env.example .env   # then put your own CoinGecko API key in .env
node src/cli.mjs radar          # one scan of the newest Solana pools
node src/cli.mjs radar --pages 3
node src/cli.mjs watch --minutes 5   # poll the radar every 5 minutes
```

Each scan prints a red/yellow/green risk board and saves a JSON snapshot to
`data/` (gitignored) so later stages can diff pools over time.

Example output (real scan, 2026-12-09):

```
PoolScout radar · 2026-12-09T02:40:00Z · 40 newest Solana pools · 2 API call(s)
Data by CoinGecko API

🟡  45  cat / SOL    age 1m  liq —      fdv $4.1k  vol1h $1.2k  traders 26
      +20 pool younger than 5 minutes; +15 no reported liquidity reserve; +10 tiny FDV ($4124)
🟡  55  MAXX / SOL   age 1m  liq $359   fdv $946   vol1h $843   traders 16
      +20 pool younger than 5 minutes; +25 thin liquidity ($359); +10 tiny FDV ($946)

🔴 5  🟡 29  🟢 6
```

## How CoinGecko API is used

PoolScout is built on CoinGecko's **onchain** endpoints (Analyst plan):

- **Onchain megafilter** (`GET /onchain/pools/megafilter?networks=solana&sort=pool_created_at_desc`)
  — the radar's core feed: server-side screening of the newest Solana pools
  with liquidity, FDV, volume, and transaction breakdowns in one call.
- **Token info** (`GET /onchain/networks/solana/tokens/{address}/info`)
  — token metadata and safety fields for the due-diligence memo.
- **Top holders** (`GET /onchain/networks/solana/tokens/{address}/top_holders`)
  — holder-concentration risk for diligence and the sentinel.

The agent polls on an interval (no webhooks) with a small, explicit call
budget: one radar scan of 40 pools costs 2 API calls. The API key is read
from `.env` only — it is never committed, printed, or logged
(see `.env.example`).

All market data shown by PoolScout is **Data by CoinGecko API**.

## How Solana is used

PoolScout reads **Solana mainnet onchain data** — DEX pools, tokens, trades,
and holders — through CoinGecko's onchain endpoints with network id
`solana`. A Phantom wallet connection (read-only: import watchlist/holdings
for the sentinel; no custody, no private keys, no transactions) is planned
for the web UI stage.

## Risk score (v0)

Every pool gets a 0–100 risk score built from named signals — pool age,
liquidity reserve, FDV, unique traders, sell-heavy flow, violent price
moves — each printed with its point value so any verdict can be audited.
🔴 ≥ 60 · 🟡 35–59 · 🟢 < 35. Deep checks (mint/freeze authority, holder
concentration) join in the due-diligence stage.

## Roadmap

- [x] New-pool radar (megafilter polling + risk score + snapshots)
- [ ] Due-diligence pipeline + token DD memo with cited numbers
- [ ] Web UI: radar feed, diligence page, daily brief
- [ ] Phantom connect (read-only watchlist import)
- [ ] Holdings sentinel: liquidity/price/concentration alerts
- [ ] 24/7 run record + demo video

## License

MIT
