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
Day 2 (2026-12-09): due-diligence pipeline + cited DD memos.
Day 3 (2026-12-09): web UI — radar feed, diligence page, daily brief,
Phantom read-only connect.
Day 4 (2026-12-09): holdings sentinel — polling alerts on liquidity
drains, price moves, authority changes, concentration spikes, with an
append-only run/alert log. It caught a real one within minutes of going
live: a watched token (`dogbaton`) fell **−77.3%** between checks and the
sentinel raised a critical alert citing the pools endpoint (see
`screenshots/4-sentinel.png`).

![Radar](screenshots/1-radar.png)
![Due diligence](screenshots/2-diligence.png)
![Daily brief](screenshots/3-brief.png)
![Sentinel](screenshots/4-sentinel.png)

## Quick start

Requirements: Node.js ≥ 20. No npm dependencies.

```sh
git clone <this-repo>
cd poolscout
cp .env.example .env   # then put your own CoinGecko API key in .env
node src/cli.mjs radar          # one scan of the newest Solana pools
node src/cli.mjs radar --pages 3
node src/cli.mjs watch --minutes 5   # poll the radar every 5 minutes
node src/cli.mjs dd <token-address>  # DD memo for any Solana token
node src/cli.mjs dd --from-radar 3   # DD memos for the 3 newest radar pools
node src/cli.mjs serve               # web UI + sentinel at http://127.0.0.1:8787
node src/cli.mjs sentinel --once     # one watchlist check, alerts to console + data/
node src/cli.mjs sentinel --minutes 5  # poll the watchlist every 5 minutes
```

The web UI (zero dependencies, served by Node on localhost) has four views:
**Radar** (newest pools, red/yellow/green, click a pool for its memo),
**Due diligence** (paste any token address; every finding cites its
endpoint), **Daily brief** (risk-board summary, reddest/calmest pools,
sentinel activity), and **Sentinel** (watchlist + alert log). The
CoinGecko key never reaches the browser — the page talks to a local
`/api/*` proxy and the key stays in the server process. Deep links work:
`/#brief`, `/#sentinel`, `/#dd=<token-address>`.

Each scan prints a red/yellow/green risk board and saves a JSON snapshot to
`data/` (gitignored) so later stages can diff pools over time. Each `dd` run
prints a Markdown due-diligence memo (also saved to `data/`) where every
finding cites its source endpoint and raw value — mint/freeze authority,
honeypot flag, holder concentration (LP/pool custody excluded, raw figure
also shown), holder count, developer holding, liquidity, liquidity/FDV,
pool age, and trading activity. Unknown data is scored as unknown, never
as a pass.

Example DD memo (real run, 2026-12-09, pool ~6 seconds old at scan time):

```markdown
# DD memo — Callstack (CK)

🔴 **Risk score 60/100** — stay away unless you can refute the red findings below.

| | Check | Points | Evidence | Source |
|---|---|---|---|---|
| ✅ | mint authority | +0 | no mint authority reported (mint_authority null or 'no') | `GET /onchain/networks/solana/tokens/{address}/info` |
| ❔ | holder concentration | +15 | top_holders returned an empty list — concentration cannot be verified yet | `GET /onchain/networks/solana/tokens/{address}/top_holders` |
| ⚠️ | liquidity | +15 | no liquidity reserve reported for this pool | `GET /onchain/pools/megafilter?networks=solana` |
| ⚠️ | pool age | +10 | pool created 2026-12-09T02:42:38Z (0 minutes old) | `GET /onchain/pools/megafilter?networks=solana` |
```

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
- **Token pools** (`GET /onchain/networks/solana/tokens/{address}/pools`)
  — the sentinel's price/liquidity feed: deepest pool per watched token,
  diffed against the previous check.

The agent polls on an interval (no webhooks) with a small, explicit call
budget: one radar scan of 40 pools costs 2 API calls; one DD memo costs
2 calls (token info + top holders), so `dd --from-radar 3` costs 7; one
sentinel check costs 3 calls per watched token (pools + info + holders).
The API key is read from `.env` only — it is never committed, printed,
logged, or sent to the browser (see `.env.example`).

Sentinel alert rules (defaults, all cited with before/after values):
deepest-pool liquidity −30% since last check (critical at −60% or under
$100), price move ≥25% (critical at −50%), mint/freeze authority appears,
changes, or is renounced, honeypot flag flips on, largest non-custody
holder share jumps ≥10 points or crosses 50%. Alerts and per-check runs
append to `data/sentinel-alerts.jsonl` / `data/sentinel-runs.jsonl` —
the agent's verifiable run record.

All market data shown by PoolScout is **Data by CoinGecko API**.

## How Solana is used

PoolScout reads **Solana mainnet onchain data** — DEX pools, tokens, trades,
and holders — through CoinGecko's onchain endpoints with network id
`solana`. The web UI also connects a **Phantom wallet read-only**
(`window.solana.connect()` for the address only — never signing, never
trading, no custody, no private keys) and imports the wallet's SPL
holdings into the sentinel watchlist via a public Solana JSON-RPC
`getTokenAccountsByOwner` read. No Phantom? Everything else works, and
tokens can be added to the watchlist manually.

## Risk score (v0)

Every pool gets a 0–100 risk score built from named signals — pool age,
liquidity reserve, FDV, unique traders, sell-heavy flow, violent price
moves — each printed with its point value so any verdict can be audited.
🔴 ≥ 60 · 🟡 35–59 · 🟢 < 35. The DD memo uses the same scale with deeper
checks: live mint authority +25, live freeze authority +20, honeypot +40,
largest non-custody holder ≥ 50% +25 (≥ 20% +15), unverifiable
concentration +15, thin/absent liquidity up to +20 — every point printed
next to the endpoint and value it came from.

## Roadmap

- [x] New-pool radar (megafilter polling + risk score + snapshots)
- [x] Due-diligence pipeline + token DD memo with cited numbers
- [x] Web UI: radar feed, diligence page, daily brief
- [x] Phantom connect (read-only watchlist import)
- [x] Holdings sentinel: liquidity/price/authority/concentration alerts
- [ ] 24/7 run record + demo video

## License

MIT
