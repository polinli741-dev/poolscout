// PoolScout — MCP server (stdio, zero dependencies).
//
// Exposes the agent to MCP clients (Claude Code, Cursor, ...) as three
// tools: poolscout_radar, poolscout_dd, poolscout_track_record. Speaks
// newline-delimited JSON-RPC 2.0 on stdin/stdout; logs go to stderr only
// so the protocol stream stays clean. The CoinGecko key is read from .env
// server-side exactly like the CLI — it never crosses the MCP wire.
// poolscout_track_record works with no key at all (local ledger); the two
// live tools explain the zero-key replay instead of failing obscurely.

import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGecko, loadEnv } from "./coingecko.mjs";
import { scanNewPools } from "./radar.mjs";
import { diligenceForToken, renderMemo } from "./diligence.mjs";
import { Ledger } from "./ledger.mjs";
import { isSolanaAddress } from "./sentinel.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export const MCP_TOOLS = [
  {
    name: "poolscout_radar",
    description:
      "Scan the newest Solana pools via CoinGecko onchain megafilter and " +
      "return each pool's PoolScout risk score (0-100, own heuristic, not " +
      "a CoinGecko field) with named signals. Data by CoinGecko API.",
    inputSchema: {
      type: "object",
      properties: {
        pages: { type: "integer", minimum: 1, maximum: 5, default: 1,
          description: "Megafilter pages to scan (20 pools per page)." },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20,
          description: "Max pools to return, newest first." },
      },
    },
  },
  {
    name: "poolscout_dd",
    description:
      "Due-diligence memo for one Solana token: mint/freeze authority, " +
      "honeypot, holder concentration, wash-trading forensics over recent " +
      "trades — every finding cites its CoinGecko endpoint and raw value. " +
      "Data by CoinGecko API.",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string",
          description: "Solana token (mint) address, base58." },
      },
      required: ["address"],
    },
  },
  {
    name: "poolscout_track_record",
    description:
      "PoolScout's outcome ledger: pools scored at T0 and revisited at " +
      "+1h/+6h/+24h — death/survival rates per red/yellow/green light " +
      "with sample sizes. Local data, works without an API key.",
    inputSchema: { type: "object", properties: {} },
  },
];

const NO_KEY =
  "COINGECKO_API_KEY is not set, so live tools cannot run. Copy " +
  ".env.example to .env and add a CoinGecko key, or try the zero-key " +
  "replay: `node src/cli.mjs demo`. poolscout_track_record works keyless.";

export async function callTool(name, args = {}, { cg = null, ledger = null } = {}) {
  if (name === "poolscout_track_record") {
    const led = ledger ?? new Ledger(join(root, "data"));
    const stats = led.stats();
    return { ...stats, recent: led.recent(20) };
  }
  if (!cg) throw new Error(NO_KEY);
  if (name === "poolscout_radar") {
    const pages = Math.min(5, Math.max(1, Number(args.pages ?? 1)));
    const limit = Math.min(100, Math.max(1, Number(args.limit ?? 20)));
    const scan = await scanNewPools(cg, { pages });
    return { ...scan, pools: scan.pools.slice(0, limit) };
  }
  if (name === "poolscout_dd") {
    const address = String(args.address ?? "");
    if (!isSolanaAddress(address))
      throw new Error("address must be a Solana base58 token address");
    const dd = await diligenceForToken(cg, address);
    return { memo: renderMemo(dd), ...dd };
  }
  throw new Error(`unknown tool: ${name}`);
}

export async function serveMcp({ input = process.stdin, output = process.stdout } = {}) {
  await loadEnv(join(root, ".env"));
  let cg = null;
  try { cg = new CoinGecko(); } catch { cg = null; }
  const ledger = new Ledger(join(root, "data"));
  const send = (msg) => output.write(JSON.stringify(msg) + "\n");
  const rl = createInterface({ input, terminal: false });
  console.error(`PoolScout MCP server on stdio (${MCP_TOOLS.length} tools, ` +
    `live tools ${cg ? "enabled" : "disabled — no API key"}).`);
  for await (const line of rl) {
    if (!line.trim()) continue;
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    const { id, method, params } = req;
    if (id === undefined || id === null) continue; // notification
    try {
      let result;
      if (method === "initialize") {
        result = {
          protocolVersion: params?.protocolVersion ?? "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "poolscout", version: "0.5.0" },
        };
      } else if (method === "ping") {
        result = {};
      } else if (method === "tools/list") {
        result = { tools: MCP_TOOLS };
      } else if (method === "tools/call") {
        const data = await callTool(params?.name, params?.arguments ?? {},
          { cg, ledger });
        result = {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          isError: false,
        };
      } else {
        send({ jsonrpc: "2.0", id,
          error: { code: -32601, message: `method not found: ${method}` } });
        continue;
      }
      send({ jsonrpc: "2.0", id, result });
    } catch (e) {
      // Tool errors are results with isError so the model can read them.
      if (method === "tools/call") {
        send({ jsonrpc: "2.0", id, result: {
          content: [{ type: "text", text: e.message }], isError: true } });
      } else {
        send({ jsonrpc: "2.0", id,
          error: { code: -32603, message: e.message } });
      }
    }
  }
}
