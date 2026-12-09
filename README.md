# PoolScout — Solana New-Pool Due Diligence & Holdings Sentinel

[![CI](https://github.com/polinli741-dev/poolscout/actions/workflows/ci.yml/badge.svg)](https://github.com/polinli741-dev/poolscout/actions/workflows/ci.yml)

**Data by CoinGecko API**

Solana launches thousands of new pools a day, and most of them are traps.
PoolScout is an autonomous agent that watches every new Solana pool, scores
its risk with named, citable signals, writes a due-diligence memo for any
token you paste in, and stands guard over your watchlist — alerting you when
liquidity drains or holder concentration spikes. Every number it shows you
carries its source.

> Built for the CoinGecko × Superteam **Long Tail** hackathon (AI Agents track).

## Judge path — 60–90 seconds, zero key

No CoinGecko key handy? You can still verify the whole product:

**▶ Online replay demo (zero install): https://polinli741-dev.github.io/poolscout/**
— the full web UI on real captured data, REPLAY banner with capture
timestamp, Data by CoinGecko API. Click a red pool → cited DD memo;
Track record tab shows T0 scores vs 1h/6h/24h outcomes.

Or locally:

```sh
git clone <this-repo> && cd poolscout   # Node ≥ 20, zero dependencies
node src/cli.mjs demo            # REPLAY of real captured data: radar board,
                                 # cited DD memos (incl. wash forensics),
                                 # wallet balances/PnL, track record
node src/cli.mjs demo --serve    # same replay in the web UI → http://127.0.0.1:8787
                                 # click a red pool → DD memo; Track record tab
                                 # shows T0 scores vs 1h/6h/24h outcomes
```

Every replay screen is labeled **REPLAY** with its capture timestamp —
real data from the live agent, never dressed up as live. With your own
key (`cp .env.example .env`), `node src/cli.mjs serve` runs the identical
UI on live data: fresh radar scan → click any pool for its cited memo →
connect Phantom (read-only) for balances/PnL + sentinel watchlist.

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
Day 5 (2026-12-09): **outcome ledger / track record** — every scan is
recorded at T0 and a stratified sample is auto-revisited at +1h/+6h/+24h
so the agent publishes whether its own red/yellow/green calls were
right. Collection started 2026-12-09 02:40 UTC and runs continuously
with `serve` (see "Track record" below).
Day 6 (2026-12-09): wallet balances/PnL (Analyst-exclusive endpoints,
Phantom read-only), wash-trading forensics in every DD memo (recent-trades
ping-pong/dominant-wallet/anomaly analysis), zero-key replay demo, and an
MCP server (`poolscout_radar` / `poolscout_dd` / `poolscout_track_record`).
Day 7 (2026-12-09): **dual-source authority verification** — every DD memo
cross-checks CoinGecko's mint/freeze authority against the Solana mint
account itself via public JSON-RPC (mismatch = red finding; Token-2022
permanent-delegate / frozen-default / transfer-hook extensions surfaced);
`holders_chart` holder-trend + `top_traders` profit-extraction findings in
DD; sentinel now watches **`liquidity_events`** (who pulled liquidity, how
much, which tx); unit tests + GitHub Actions CI that run with **zero API
key** (`npm test`, 12 tests).
Day 8 (2026-12-09): **exit-liquidity simulation** — every DD memo asks
Jupiter's public quote API what selling $100 / $1,000 worth would actually
return vs CoinGecko spot (no route out = red finding; real catch: a fresh
pool with a quoted price but *no Jupiter route to sell at all*);
**OHLCV price-path sparkline** + drawdown finding in the diligence page;
**clickable evidence drawer** on every finding (raw values, endpoint,
fetch time); sentinel alerts can push to **Telegram/Discord webhooks**
(URL from `.env` only). Tests now 16, still zero-key.

![Radar](screenshots/1-radar.png)
![Due diligence](screenshots/2-diligence.png)
![Daily brief](screenshots/3-brief.png)
![Sentinel](screenshots/4-sentinel.png)
![Track record](screenshots/5-track-record.png)
![Wallet balances + PnL](screenshots/6-wallet.png)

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
node src/cli.mjs ledger              # track record: T0 scores vs 1h/6h/24h outcomes
node src/cli.mjs ledger --revisit    # record every due outcome now
node src/cli.mjs ledger --export     # export summary to docs/track-record.json
node src/cli.mjs wallet <address>    # balances + PnL report for any wallet
node src/cli.mjs demo [--serve]      # zero-key replay (no .env needed)
node src/cli.mjs mcp                 # MCP server on stdio (see below)
```

The web UI (zero dependencies, served by Node on localhost) has six views:
**Radar** (newest pools, red/yellow/green, click a pool for its memo),
**Due diligence** (paste any token address; every finding cites its
endpoint), **Daily brief** (risk-board summary, reddest/calmest pools,
sentinel activity), **Sentinel** (watchlist + alert log), **Wallet**
(balances + realized/unrealized PnL for the connected Phantom or any
pasted address), and **Track record** (the outcome ledger: how many red
pools actually died within 24h, how many green pools survived, every
tracked pool listed). The CoinGecko key never reaches the browser — the
page talks to a local `/api/*` proxy and the key stays in the server
process. Deep links work: `/#brief`, `/#sentinel`, `/#wallet`, `/#track`,
`/#dd=<token-address>`.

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
- **Pool by address** (`GET /onchain/networks/solana/pools/{address}`)
  — the outcome ledger's revisit feed: the same pool re-fetched at
  +1h/+6h/+24h to record what actually happened to it.
- **Recent trades** (`GET /onchain/networks/solana/tokens/{address}/trades`)
  — wash-trading forensics in every DD memo: both-sides (ping-pong) wallet
  volume share, dominant-wallet share, trades-per-wallet concentration,
  CoinGecko's `is_anomalous` flags, and volume-vs-liquidity turnover.
  Wash findings are capped at +25 points so they cannot swamp the
  structural checks; a sample under 20 trades is scored *unknown*, never
  a pass. (Real catch on day one: a fresh pool whose last 26 trades were
  95.5% round-trip volume from 2 both-sides wallets.)
- **Wallet balances + PnL** (`GET /onchain/wallets/{address}/balances`,
  `GET /onchain/wallets/{address}/pnl`, Analyst-exclusive) — after a
  read-only Phantom connect (or for any pasted address): holdings with
  USD values and 24h moves, realized/unrealized PnL totals and per-token
  stats, each figure citing its endpoint. Holdings also import into the
  sentinel watchlist, so the agent guards the wallet you actually hold.
- **Holders chart** (`GET /onchain/networks/solana/tokens/{address}/holders_chart`,
  Analyst-exclusive) — holder-count trend in every DD memo: first → peak →
  latest, with a warning when the holder base is down ≥30% from peak.
- **Top traders** (`GET /onchain/networks/solana/tokens/{address}/top_traders`,
  Analyst-exclusive) — profit-extraction check: if one wallet took ≥50% of
  all realized profit in the top list, the memo flags the insider-exit
  shape; sell-only wallets are counted too.
- **Liquidity events** (`GET /onchain/networks/solana/pools/{pool}/liquidity_events`,
  Analyst-exclusive) — the sentinel's rug-pull early warning: each check
  diffs the deepest pools' add/remove events and alerts on new removes
  (≥$500 or ≥10% of reserve; critical at ≥30%), naming the wallet, amount,
  time and tx hash. Coverage is per-DEX — untracked DEXes return HTTP 400
  and degrade to an explicit `tracked: false`, never a crash or a silent
  pass.

- **Pool OHLCV** (`GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5`)
  — 48 x 5-minute candles on the deepest pool: price-path sparkline in the
  diligence page plus a drawdown finding (a pool that already collapsed
  ≥70% peak-to-trough in the window is flagged red). Evidence cites
  unit-free moves only (change %, drawdown %, volume).

The agent polls on an interval with a small, explicit call
budget: one radar scan of 40 pools costs 2 API calls; one DD memo costs
6–7 calls (token info + top holders + recent trades + holders chart + top
traders + OHLCV, plus token pools when no radar context, a free Solana
RPC mint read, and two keyless Jupiter quotes), so `dd --from-radar 3`
costs ~19; one wallet report costs 2 calls; one sentinel check costs 4–6 calls
per watched token (pools + info + holders + liquidity events for up to
the 3 deepest pools).
The API key is read from `.env` only — it is never committed, printed,
logged, or sent to the browser (see `.env.example`).

Sentinel alert rules (defaults, all cited with before/after values):
deepest-pool liquidity −30% since last check (critical at −60% or under
$100), new liquidity-remove events from `liquidity_events` (≥$500 or
≥10% of reserve, critical at ≥30% — wallet, amount and tx named), price
move ≥25% (critical at −50%), mint/freeze authority appears,
changes, or is renounced, honeypot flag flips on, largest non-custody
holder share jumps ≥10 points or crosses 50%. Alerts and per-check runs
append to `data/sentinel-alerts.jsonl` / `data/sentinel-runs.jsonl` —
the agent's verifiable run record. Alerts can also push to Telegram or
Discord: set `POOLSCOUT_TELEGRAM_WEBHOOK_URL` (+ `POOLSCOUT_TELEGRAM_CHAT_ID`),
`POOLSCOUT_DISCORD_WEBHOOK_URL`, or a generic `POOLSCOUT_WEBHOOK_URL` in
`.env` (see `.env.example`). The URL is a credential — read from `.env`
only, never logged or committed; run records note only configured /
delivered / failed counts.

All market data shown by PoolScout is **Data by CoinGecko API**.

## How Solana is used

PoolScout reads **Solana mainnet onchain data** — DEX pools, tokens, trades,
and holders — through CoinGecko's onchain endpoints with network id
`solana`. The web UI also connects a **Phantom wallet read-only**
(`window.solana.connect()` for the address only — never signing, never
trading, no custody, no private keys), shows the wallet's **balances and
PnL** from CoinGecko's Analyst wallet endpoints, and imports its SPL
holdings into the sentinel watchlist via a public Solana JSON-RPC
`getTokenAccountsByOwner` read. No Phantom? Paste any wallet address for
the same report; everything else works, and tokens can be added to the
watchlist manually.

**Dual-source authority verification:** mint/freeze authority decides
whether supply can be inflated or wallets frozen, so PoolScout does not
trust one source for it. Every DD memo also reads the mint account
directly from Solana mainnet (JSON-RPC `getAccountInfo`, jsonParsed) and
cross-checks it against CoinGecko's token info. Agreement is cited with
the slot number; **disagreement is a red finding (+15)** naming both
values — trust the chain, and treat the discrepancy itself as risk.
The RPC read also surfaces Token-2022 extension risks CoinGecko does not
report: permanent delegate (can move/burn holder tokens), frozen default
account state, and transfer hooks.

**Exit-liquidity simulation (Jupiter):** a quoted price is not an exit.
Every DD memo also requests sell quotes from Jupiter's public, keyless
quote API (`GET https://lite-api.jup.ag/swap/v1/quote`) for $100 and
$1,000 worth of the token into USDC, and reports what would actually come
back vs CoinGecko spot, route included. No route at $100 is a red finding
(+20) — the price may be unexit-able; exit cost ≥25% is red, ≥10% yellow.
Quote only: PoolScout never builds, signs, or sends a transaction.

## Risk score (v0)

Every pool gets a 0–100 risk score built from named signals — pool age,
liquidity reserve, FDV, unique traders, sell-heavy flow, violent price
moves — each printed with its point value so any verdict can be audited.
🔴 ≥ 60 · 🟡 35–59 · 🟢 < 35. The DD memo uses the same scale with deeper
checks: live mint authority +25, live freeze authority +20, honeypot +40,
largest non-custody holder ≥ 50% +25 (≥ 20% +15), unverifiable
concentration +15, thin/absent liquidity up to +20, wash-trading
forensics up to +25 (ping-pong volume ≥50% +15, dominant wallet ≥40%
+10, anomalous-trade share ≥10% +10, …) — every point printed next to
the endpoint and value it came from.

## Track record — the outcome ledger

Most risk tools score a pool once and never check themselves.
PoolScout keeps receipts:

1. **T0**: every radar scan is appended to `data/ledger.jsonl`
   (first sighting per pool — history is never rewritten) with the
   pool's score, light, liquidity, price and the named signals behind
   the score.
2. **Stratified sample**: up to 2 newly-seen pools per light per scan
   are marked *tracked*, so red, yellow and green are all followed —
   not just the pools that look interesting later.
3. **Revisits**: tracked pools are automatically re-fetched at
   **+1h, +6h and +24h** and the outcome recorded: liquidity/price
   change, and **dead** vs **survived**. Death needs *multi-signal
   confirmation* (v2 rule, 2026-12-09): pool gone, price down ≥ 90%,
   or reserve collapsed **and** price down ≥ 50%. The first 1h batch
   taught us why: on pumpswap/meteora-dbc the `reserve_in_usd` field
   collapses to ~$0 on liquidity migration (DBC graduation → DAMM)
   while the token keeps trading at a *higher* price — 6 of 8 green
   "deaths" were up +12%…+182% with six-figure volume. Reserve
   collapsed with price held is recorded as **migrated**, excluded
   from rates and shown separately. Historical outcomes are
   re-derived under v2 from their stored numbers (original status
   kept for audit); the append-only ledger is never rewritten.
   Fetch failures are recorded as *unknown*, excluded from rates,
   and shown — never quietly counted as survived.
4. **Published**: the web UI's Track record tab and
   `node src/cli.mjs ledger` show, per light and horizon, sample size
   next to every rate ("🔴 +24h: dead 41 / n=58, death rate 70.7%"),
   plus every tracked pool with its T0 score and outcome, so anyone
   can audit the claim pool by pool. `ledger --export` writes the
   summary to `docs/track-record.json` for publication.

Collection runs inside `serve`: a radar scan + T0 recording +
due-revisit pass every 10 minutes (`LEDGER_MINUTES` to change),
starting immediately on boot, with state rebuilt from the append-only
ledger file — restarts do not gap the record. To keep it collecting
24/7, keep the server up, e.g.
`nohup node src/cli.mjs serve > poolscout.log 2>&1 &` and check
`curl http://127.0.0.1:8787/api/track-record`.

Small samples are reported as small samples. The ledger started
2026-12-09; by submission it holds days of real, unedited outcomes —
including the calls we got wrong.

> **Score disclaimer:** the 0–100 risk score and red/yellow/green
> lights are PoolScout's own heuristic computed from CoinGecko data.
> They are **not a CoinGecko field**, rating, or endorsement.

> **Not a Builder Kit reskin:** the Long Tail Builder Kit's AI-agent
> recipe is a news-linked holdings brief and its trading recipe is a
> megafilter → Buy/Watch/Avoid screener. PoolScout is neither: it is a
> risk due-diligence + sentinel agent whose core loop is *score →
> record at T0 → revisit the outcome → publish the track record*.
> No buy/sell signals, no news brief as the main line; the ledger,
> cited DD memos and holdings sentinel are original work built during
> the hackathon window.

## MCP server

PoolScout is also an MCP server (stdio, zero dependencies) so an AI
assistant can call the agent directly:

```json
{ "mcpServers": { "poolscout": {
  "command": "node", "args": ["src/cli.mjs", "mcp"], "cwd": "<path-to-poolscout>"
} } }
```

Tools: **`poolscout_radar`** (newest pools + risk scores),
**`poolscout_dd`** (cited DD memo for a token address, wash forensics
included), **`poolscout_track_record`** (outcome-ledger stats — works
with no API key). The key stays in `.env` on the server side and never
crosses the MCP wire; without a key the live tools say so and point at
the zero-key replay instead of failing obscurely.

## Zero-key replay

`fixtures/demo-replay.json` is a snapshot of real data captured from the
live agent (radar scan, two DD memos, a wallet report, track-record
stats). `node src/cli.mjs demo` prints it; `demo --serve` browses it in
the web UI under a REPLAY banner with the capture timestamp. The same
replay is published as a static site in `docs/` (GitHub Pages:
https://polinli741-dev.github.io/poolscout/; rebuild with
`node scripts/build-pages.mjs` after refreshing the fixture). No key, no
network, no install — a judge can verify radar → memo → wallet → track
record in about a minute, then repeat it live with their own key.

## Roadmap

- [x] New-pool radar (megafilter polling + risk score + snapshots)
- [x] Due-diligence pipeline + token DD memo with cited numbers
- [x] Web UI: radar feed, diligence page, daily brief
- [x] Phantom connect (read-only watchlist import)
- [x] Holdings sentinel: liquidity/price/authority/concentration alerts
- [x] Outcome ledger: T0 scores + 1h/6h/24h revisits + track-record page
- [x] Wallet balances/PnL (Analyst endpoints) after Phantom read-only connect
- [x] Wash-trading forensics in DD memos (recent-trades ping-pong analysis)
- [x] Zero-key replay demo + README judge path
- [x] MCP server: radar / dd / track-record tools
- [x] Online replay demo on GitHub Pages (docs/, zero key)
- [x] Dual-source authority verification (CoinGecko vs Solana RPC mint read)
- [x] Liquidity-events sentinel alerts (who pulled, how much, which tx)
- [x] Holders-chart trend + top-traders extraction checks in DD
- [x] Unit tests + GitHub Actions CI (zero key: `npm test`)
- [ ] 24/7 run record (collecting since 2026-12-09)
- [ ] Demo video (≤3 min) + Earn submission

## License

MIT
