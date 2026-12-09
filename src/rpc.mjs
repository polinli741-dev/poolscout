// PoolScout — Solana RPC dual-source authority verification (M7).
// CoinGecko token info reports mint/freeze authority, but a risk agent
// should not trust one source for the two fields that decide whether
// supply can be inflated or wallets frozen. This module reads the mint
// account directly from Solana mainnet via public JSON-RPC
// (getAccountInfo, jsonParsed — no key, no signing) and cross-checks it
// against the CoinGecko values. A mismatch is flagged red in the DD memo:
// either source being stale or wrong is itself a risk signal.

export const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";

// Parse a jsonParsed mint account (SPL Token or Token-2022) into the
// authority fields PoolScout checks. Token-2022 extensions that can move
// or freeze holder funds (permanent delegate, transfer hook, default
// account state frozen) are surfaced too — CoinGecko does not report them.
export function parseMintAccount(result) {
  const value = result?.value ?? null;
  if (!value) return null;
  const parsed = value.data?.parsed ?? null;
  if (!parsed || parsed.type !== "mint") {
    return { isMint: false, owner: value.owner ?? null };
  }
  const info = parsed.info ?? {};
  const extensions = (info.extensions ?? []).map((e) => ({
    extension: e.extension ?? null,
    state: e.state ?? null,
  }));
  const ext = (name) => extensions.find((e) => e.extension === name)?.state ?? null;
  const permanentDelegate = ext("permanentDelegate")?.delegate ?? null;
  const transferHook = ext("transferHook")?.programId ?? null;
  const defaultState = ext("defaultAccountState")?.state ?? null;
  return {
    isMint: true,
    owner: value.owner ?? null,
    program: value.owner === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
      ? "token-2022" : "spl-token",
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    decimals: info.decimals ?? null,
    supply: info.supply ?? null,
    isInitialized: info.isInitialized ?? null,
    permanentDelegate,
    transferHookProgram: transferHook,
    defaultAccountState: defaultState,
    extensions: extensions.map((e) => e.extension).filter(Boolean),
  };
}

export async function fetchMintAuthorities(address, { rpcUrl = DEFAULT_RPC_URL } = {}) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "getAccountInfo",
      params: [address, { encoding: "jsonParsed", commitment: "confirmed" }],
    }),
  });
  if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`Solana RPC: ${body.error.message ?? "unknown error"}`);
  return {
    ...parseMintAccount(body.result),
    slot: body.result?.context?.slot ?? null,
    source: "Solana JSON-RPC getAccountInfo (jsonParsed, confirmed)",
  };
}

// Pure cross-check: CoinGecko token info vs onchain mint account.
// Returns one entry per authority field plus Token-2022 extension risks.
export function compareAuthorities(token, rpc) {
  if (!rpc || rpc.isMint === false) {
    return { status: "unavailable", mismatches: [], extensionRisks: [] };
  }
  const mismatches = [];
  for (const [field, label] of [["mintAuthority", "mint"], ["freezeAuthority", "freeze"]]) {
    const cg = token[field] ?? null;
    const chain = rpc[field] ?? null;
    if (cg !== chain) mismatches.push({ field, label, coingecko: cg, onchain: chain });
  }
  const extensionRisks = [];
  if (rpc.permanentDelegate) {
    extensionRisks.push({
      kind: "permanent delegate",
      detail: `Token-2022 permanent delegate ${rpc.permanentDelegate} can transfer/burn holder tokens without approval`,
    });
  }
  if (rpc.defaultAccountState === "frozen") {
    extensionRisks.push({
      kind: "default account state",
      detail: "Token-2022 default account state is frozen — new holder accounts start frozen",
    });
  }
  if (rpc.transferHookProgram) {
    extensionRisks.push({
      kind: "transfer hook",
      detail: `Token-2022 transfer hook program ${rpc.transferHookProgram} runs on every transfer`,
    });
  }
  return {
    status: mismatches.length ? "mismatch" : "agree",
    mismatches,
    extensionRisks,
  };
}
