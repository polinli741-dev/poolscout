// PoolScout unit tests — pure logic only, zero API key, zero network.
// Run: npm test   (node --test)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeWashTrading, assessDiligence, normalizeHoldersChart,
  normalizeTokenInfo, normalizeTopHolders, normalizeTopTraders,
} from "../src/diligence.mjs";
import { compareAuthorities, parseMintAccount } from "../src/rpc.mjs";
import { diffSnapshots, normalizeLiquidityEvents } from "../src/sentinel.mjs";
import { loadReplayFixture, renderReplay } from "../src/replay.mjs";

const cleanToken = {
  mintAuthority: null, freezeAuthority: null, isHoneypot: false,
  holderCount: 500, developerHoldingPct: 1, gtScore: 80,
  gtVerified: true, hasWebsite: true, hasTwitter: true, hasTelegram: false,
};
const cleanHolders = {
  holders: [{ address: "a", percentage: 5 }], custodyCount: 0,
  top1ExCustodyPct: 5, top10ExCustodyPct: 30, top10Pct: 30,
};
const cleanRpc = {
  isMint: true, program: "spl-token", slot: 123,
  mintAuthority: null, freezeAuthority: null, extensions: [],
  permanentDelegate: null, transferHookProgram: null, defaultAccountState: null,
};
const cleanChart = normalizeHoldersChart({ data: { attributes: {
  token_holders_list: [["2026-12-01T00:00:00Z", 100], ["2026-12-09T00:00:00Z", 500]],
} } });
const cleanTraders = normalizeTopTraders({ data: { attributes: { traders: [
  { address: "w1", realized_pnl_usd: "10", total_buy_count: 3, total_sell_count: 2 },
  { address: "w2", realized_pnl_usd: "9", total_buy_count: 2, total_sell_count: 2 },
] } } });
const cleanWash = analyzeWashTrading(
  Array.from({ length: 30 }, (_, i) => ({
    wallet: `wallet${i}`, kind: i % 3 ? "buy" : "sell",
    volumeUsd: 100, isAnomalous: false,
  })), { poolReserveUsd: 100000 });

test("clean token scores green with dual-source agreement", () => {
  const dd = assessDiligence({ token: cleanToken, holders: cleanHolders,
    wash: cleanWash, rpc: cleanRpc, chart: cleanChart, topTraders: cleanTraders });
  assert.equal(dd.light, "green");
  assert.ok(dd.findings.some((f) =>
    f.check === "authority cross-check (RPC)" && f.verdict === "pass"));
});

test("authority mismatch CoinGecko vs chain is flagged red +15", () => {
  const rpc = { ...cleanRpc, mintAuthority: "SomeAuthority111111111111111111111111111" };
  const cross = compareAuthorities(cleanToken, rpc);
  assert.equal(cross.status, "mismatch");
  const dd = assessDiligence({ token: cleanToken, holders: cleanHolders,
    wash: cleanWash, rpc, chart: cleanChart, topTraders: cleanTraders });
  const f = dd.findings.find((x) => x.check === "authority mismatch: mint");
  assert.equal(f.verdict, "fail");
  assert.equal(f.points, 15);
  assert.match(f.evidence, /SOURCES DISAGREE/);
});

test("Token-2022 permanent delegate is a red finding", () => {
  const rpc = { ...cleanRpc, program: "token-2022",
    permanentDelegate: "Delegate1111111111111111111111111111111",
    extensions: ["permanentDelegate"] };
  const dd = assessDiligence({ token: cleanToken, holders: cleanHolders,
    wash: cleanWash, rpc, chart: cleanChart, topTraders: cleanTraders });
  assert.ok(dd.findings.some((f) =>
    f.check === "token-2022: permanent delegate" && f.verdict === "fail"));
});

test("parseMintAccount reads jsonParsed mint + extensions", () => {
  const parsed = parseMintAccount({ value: {
    owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    data: { parsed: { type: "mint", info: {
      mintAuthority: null, freezeAuthority: "Freeze111", decimals: 6,
      supply: "1000", isInitialized: true,
      extensions: [{ extension: "permanentDelegate",
        state: { delegate: "Del111" } }],
    } } },
  } });
  assert.equal(parsed.program, "token-2022");
  assert.equal(parsed.freezeAuthority, "Freeze111");
  assert.equal(parsed.permanentDelegate, "Del111");
  assert.equal(parseMintAccount({ value: null }), null);
});

test("normalizeTokenInfo treats 'no' authority as none", () => {
  const t = normalizeTokenInfo({ data: { attributes: {
    mint_authority: "no", freeze_authority: null, is_honeypot: "no",
  } } });
  assert.equal(t.mintAuthority, null);
  assert.equal(t.freezeAuthority, null);
});

test("holder concentration excludes LP custody accounts", () => {
  const h = normalizeTopHolders({ data: { attributes: { holders: [
    { rank: 1, address: "lp", label: "LP", percentage: 60 },
    { rank: 2, address: "whale", label: null, percentage: 25 },
  ] } } });
  assert.equal(h.custodyCount, 1);
  assert.equal(h.top1ExCustodyPct, 25);
  assert.equal(h.top10Pct, 85);
});

test("wash forensics: ping-pong volume share", () => {
  const trades = [
    ...Array.from({ length: 10 }, () => ({ wallet: "a", kind: "buy", volumeUsd: 100 })),
    ...Array.from({ length: 10 }, () => ({ wallet: "a", kind: "sell", volumeUsd: 100 })),
  ];
  const wash = analyzeWashTrading(trades);
  assert.equal(wash.pingPongSharePct, 100);
  assert.equal(wash.bothSidesWallets, 1);
});

test("holders_chart drawdown + top-trader extraction findings", () => {
  const chart = normalizeHoldersChart({ data: { attributes: {
    token_holders_list: [["2026-12-01T00:00:00Z", 1000],
      ["2026-12-05T00:00:00Z", 1000], ["2026-12-09T00:00:00Z", 500]],
  } } });
  assert.equal(chart.drawdownFromPeakPct, 50);
  const traders = normalizeTopTraders({ data: { attributes: { traders: [
    { address: "insider", realized_pnl_usd: "9000",
      total_buy_count: 0, total_sell_count: 5 },
    { address: "other", realized_pnl_usd: "1000",
      total_buy_count: 2, total_sell_count: 2 },
  ] } } });
  assert.equal(traders.topShareOfRealizedPct, 90);
  assert.equal(traders.sellOnlyCount, 1);
  const dd = assessDiligence({ token: cleanToken, holders: cleanHolders,
    wash: cleanWash, rpc: cleanRpc, chart, topTraders: traders });
  assert.ok(dd.findings.some((f) => f.check === "holder trend" && f.verdict === "warn"));
  assert.ok(dd.findings.some((f) => f.check === "top traders" && f.verdict === "warn"));
});

const snap = (over = {}) => ({
  address: "tok", symbol: "TOK", checkedAt: "2026-12-09T00:00:00Z",
  reserveUsd: 10000, priceUsd: 1, mintAuthority: null, freezeAuthority: null,
  isHoneypot: false, top1ExCustodyPct: 10,
  liquidityEvents: { tracked: true, poolAddress: "pool1", events: [] },
  sources: { priceLiquidity: "p", authorities: "a", concentration: "c",
    liquidityEvents: "GET /onchain/networks/solana/pools/{pool}/liquidity_events" },
  ...over,
});

test("sentinel: new big liquidity-remove event alerts, seen/small do not", () => {
  const prev = snap({ liquidityEvents: { tracked: true, poolAddress: "pool1",
    events: [{ txHash: "old", kind: "remove", volumeUsd: 9000,
      from: "x", at: "2026-12-08T00:00:00Z" }] } });
  const curr = snap({ liquidityEvents: { tracked: true, poolAddress: "pool1",
    events: [
      { txHash: "rug", kind: "remove", volumeUsd: 4000,
        from: "devwallet", at: "2026-12-09T01:00:00Z" },
      { txHash: "dust", kind: "remove", volumeUsd: 5,
        from: "y", at: "2026-12-09T01:01:00Z" },
      { txHash: "old", kind: "remove", volumeUsd: 9000,
        from: "x", at: "2026-12-08T00:00:00Z" },
    ] } });
  const alerts = diffSnapshots(prev, curr);
  const removes = alerts.filter((a) => a.type === "liquidity-remove");
  assert.equal(removes.length, 1);
  assert.equal(removes[0].severity, "critical"); // 40% of reserve
  assert.match(removes[0].message, /devwallet/);
});

test("sentinel: untracked DEX / pool switch never false-alarms", () => {
  const prev = snap();
  const untracked = snap({ liquidityEvents:
    { tracked: false, poolAddress: "pool1", events: [] } });
  assert.equal(diffSnapshots(prev, untracked)
    .filter((a) => a.type === "liquidity-remove").length, 0);
  const switched = snap({ liquidityEvents: { tracked: true, poolAddress: "pool2",
    events: [{ txHash: "new", kind: "remove", volumeUsd: 9000,
      from: "z", at: "2026-12-09T01:00:00Z" }] } });
  assert.equal(diffSnapshots(prev, switched)
    .filter((a) => a.type === "liquidity-remove").length, 0);
});

test("normalizeLiquidityEvents keeps kind/from/volume", () => {
  const events = normalizeLiquidityEvents({ data: [{ attributes: {
    tx_hash: "abc", kind: "remove", tx_from_address: "w",
    block_timestamp: "2026-12-09T00:00:00Z", volume_in_usd: "123.4",
  } }] });
  assert.deepEqual(events, [{ txHash: "abc", kind: "remove", from: "w",
    at: "2026-12-09T00:00:00Z", volumeUsd: 123.4 }]);
});

test("zero-key replay fixture loads and renders", () => {
  const fixture = loadReplayFixture();
  const text = renderReplay(fixture);
  assert.match(text, /REPLAY|replay/i);
  assert.ok(text.length > 200);
});

import { exitFindings, jupiterExitQuote } from "../src/jupiter.mjs";
import { normalizeOhlcv } from "../src/diligence.mjs";
import { formatAlert, notifyAlerts, webhookPayload, webhookTargets } from "../src/notify.mjs";

test("jupiter exit quote: realized out + exit cost vs spot", async () => {
  const fakeFetch = async () => ({ ok: true, json: async () => ({
    outAmount: "92000000", priceImpactPct: "7.5",
    routePlan: [{ swapInfo: { label: "Raydium" } }], contextSlot: 1 }) });
  const q = await jupiterExitQuote({ mint: "Mint111", decimals: 6,
    spotPriceUsd: 0.001, usdIn: 100, fetchImpl: fakeFetch });
  assert.equal(q.status, "ok");
  assert.equal(q.outUsd, 92);
  assert.ok(Math.abs(q.exitCostPct - 8) < 1e-9);
  const rows = exitFindings({ spotPriceUsd: 0.001, quotes: [q] });
  assert.equal(rows[0].verdict, "warn");
});

test("jupiter no-route is a fail finding, unknown stays unknown", async () => {
  const noRoute = async () => ({ ok: false, status: 400,
    text: async () => '{"errorCode":"NO_ROUTES_FOUND"}' });
  const q = await jupiterExitQuote({ mint: "Mint111", decimals: 6,
    spotPriceUsd: 1, usdIn: 100, fetchImpl: noRoute });
  assert.equal(q.status, "no-route");
  assert.equal(exitFindings({ quotes: [q] })[0].verdict, "fail");
  const missing = await jupiterExitQuote({ mint: "Mint111", decimals: null,
    spotPriceUsd: null, usdIn: 100, fetchImpl: noRoute });
  assert.equal(missing.status, "unknown");
});

test("normalizeOhlcv: chronological, change + max drawdown", () => {
  const o = normalizeOhlcv({ data: { attributes: { ohlcv_list: [
    [300, 8, 9, 4, 5, 100], [200, 10, 12, 8, 8, 200], [100, 10, 11, 9, 10, 50],
  ] } } });
  assert.equal(o.candles.length, 3);
  assert.equal(o.firstClose, 10);
  assert.equal(o.lastClose, 5);
  assert.equal(o.changePct, -50);
  assert.ok(Math.abs(o.maxDrawdownPct - (12 - 4) / 12 * 100) < 1e-9);
});

test("webhook targets/payloads: discord content, telegram text+chat, no url leak", async () => {
  const env = { POOLSCOUT_DISCORD_WEBHOOK_URL: "https://discord.example/hook",
    POOLSCOUT_TELEGRAM_WEBHOOK_URL: "https://api.telegram.org/botX/sendMessage",
    POOLSCOUT_TELEGRAM_CHAT_ID: "42" };
  const targets = webhookTargets(env);
  assert.equal(targets.length, 2);
  const alert = { severity: "critical", symbol: "DOG", type: "liquidity-gone",
    message: "pool drained", at: "2026-12-09T00:00:00Z", source: "GET /x",
    address: "Addr111" };
  assert.match(webhookPayload(targets[0], [alert]).content, /PoolScout/);
  const tg = webhookPayload(targets[1], [alert]);
  assert.equal(tg.chat_id, "42");
  assert.match(formatAlert(alert), /Data by CoinGecko API/);
  const seen = [];
  const summary = await notifyAlerts([alert], { env, log: () => {},
    fetchImpl: async (url) => { seen.push(url); return { ok: true }; } });
  assert.deepEqual(summary, { configured: 2, delivered: 2, failed: 0 });
  assert.ok(!JSON.stringify(summary).includes("discord.example"));
  const none = await notifyAlerts([alert], { env: {}, log: () => {} });
  assert.deepEqual(none, { configured: 0, delivered: 0, failed: 0 });
});

test("ledger v2: reserve collapse with price up is migrated, not dead", async () => {
  const { Ledger } = await import("../src/ledger.mjs");
  const l = new Ledger("/tmp/poolscout-test-ledger-nonexistent");
  const t0 = { dex: "pumpswap", reserveUsd: 15807, priceUsd: 8.7e-6 };
  assert.equal(l.classify(t0, { reserveUsd: 0.0004, priceUsd: 1.42e-5 }).status, "migrated");
  assert.equal(l.classify(t0, { reserveUsd: 0, priceUsd: 1e-9 }).status, "dead");
  assert.equal(l.classify(t0, { reserveUsd: 50, priceUsd: 3e-6 }).status, "dead"); // collapsed + price -65%
  assert.equal(l.classify({ dex: "pump-fun", reserveUsd: 110, priceUsd: 1e-7 },
    { reserveUsd: 81, priceUsd: 0.95e-7 }).status, "survived"); // thin but trading
  const eff = l.effectiveOutcome(t0, { status: "dead", reason: "old", reserveUsd: 0, priceUsd: 1.42e-5 });
  assert.equal(eff.status, "migrated");
  assert.equal(eff.originalStatus, "dead");
});
