#!/usr/bin/env node
/**
 * Register the Minch AI Telegram webhook.
 *
 *   TELEGRAM_BOT_TOKEN=123:abc \
 *   TELEGRAM_WEBHOOK_SECRET=$(openssl rand -hex 32) \
 *   node backend/scripts/set-telegram-webhook.mjs https://api.minch.ai
 *
 * Telegram requires a public HTTPS URL; use ngrok/cloudflared for local tests.
 */

const baseUrl = process.argv[2];
if (!baseUrl) {
  console.error("Usage: node set-telegram-webhook.mjs https://your-public-domain");
  process.exit(1);
}

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("TELEGRAM_BOT_TOKEN is required");
  process.exit(1);
}

const webhookUrl = `${baseUrl.replace(/\/+$/, "")}/api/telegram`;
const payload = {
  url: webhookUrl,
  allowed_updates: ["message", "edited_message"],
  drop_pending_updates: true,
};
if (process.env.TELEGRAM_WEBHOOK_SECRET) {
  payload.secret_token = process.env.TELEGRAM_WEBHOOK_SECRET;
}

const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});
const body = await response.json();
if (!body.ok) {
  console.error("Failed to set webhook:", body.description ?? response.status);
  process.exit(1);
}
console.log(`Webhook registered: ${webhookUrl}`);
