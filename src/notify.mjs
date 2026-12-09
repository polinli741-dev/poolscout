// PoolScout — sentinel alert push via user webhook (S5).
// The sentinel already logs every alert locally; this optionally pushes
// them to Telegram/Discord so the agent can actually reach its human at
// 3am when a pool is being drained. The webhook URL is a credential: it is
// read ONLY from the environment (.env), never logged, never committed,
// never echoed back in API responses or run records — only whether a
// delivery was configured / succeeded / failed is recorded.
//
// Configure ONE of:
//   POOLSCOUT_DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
//   POOLSCOUT_TELEGRAM_WEBHOOK_URL=https://api.telegram.org/bot<token>/sendMessage?chat_id=<id>
//   POOLSCOUT_WEBHOOK_URL=<any endpoint accepting JSON {text}>
// Telegram: create a bot with @BotFather, put the sendMessage URL above
// (chat_id may also be given separately as POOLSCOUT_TELEGRAM_CHAT_ID).
// Discord: channel settings -> integrations -> webhooks -> copy URL.

const ICON = { critical: "🚨", warn: "⚠️", info: "ℹ️" };

export function webhookTargets(env = process.env) {
  const targets = [];
  if (env.POOLSCOUT_DISCORD_WEBHOOK_URL)
    targets.push({ kind: "discord", url: env.POOLSCOUT_DISCORD_WEBHOOK_URL });
  if (env.POOLSCOUT_TELEGRAM_WEBHOOK_URL)
    targets.push({ kind: "telegram", url: env.POOLSCOUT_TELEGRAM_WEBHOOK_URL,
      chatId: env.POOLSCOUT_TELEGRAM_CHAT_ID ?? null });
  if (env.POOLSCOUT_WEBHOOK_URL)
    targets.push({ kind: "generic", url: env.POOLSCOUT_WEBHOOK_URL });
  return targets;
}

export function formatAlert(alert) {
  return `${ICON[alert.severity] ?? "🔔"} PoolScout [${alert.severity}] ` +
    `${alert.symbol ?? alert.address} ${alert.type}: ${alert.message}\n` +
    `${alert.at} · source: ${alert.source} · Data by CoinGecko API`;
}

// Pure payload builder per target kind, exported for unit tests.
export function webhookPayload(target, alerts) {
  const text = alerts.map(formatAlert).join("\n\n").slice(0, 1900);
  if (target.kind === "discord") return { content: text };
  if (target.kind === "telegram") {
    const payload = { text, disable_web_page_preview: true };
    // chat_id may ride in the URL query or the separate env var.
    if (target.chatId) payload.chat_id = target.chatId;
    return payload;
  }
  return { text, content: text, alerts };
}

// Push alerts to every configured webhook. Never throws: a dead webhook
// must not break the sentinel check that produced the alert. Returns a
// delivery summary with NO urls in it.
export async function notifyAlerts(alerts, { env = process.env,
  fetchImpl = fetch, log = console.log } = {}) {
  const targets = webhookTargets(env);
  if (!targets.length) return { configured: 0, delivered: 0, failed: 0 };
  if (!alerts.length) return { configured: targets.length, delivered: 0, failed: 0 };
  let delivered = 0, failed = 0;
  for (const target of targets) {
    try {
      const res = await fetchImpl(target.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(webhookPayload(target, alerts)),
      });
      if (res.ok) delivered += 1;
      else { failed += 1; log(`webhook (${target.kind}): HTTP ${res.status}`); }
    } catch (e) {
      failed += 1;
      log(`webhook (${target.kind}): delivery failed (${e.message})`);
    }
  }
  if (delivered) log(`webhook: pushed ${alerts.length} alert(s) to ${delivered} target(s)`);
  return { configured: targets.length, delivered, failed };
}
