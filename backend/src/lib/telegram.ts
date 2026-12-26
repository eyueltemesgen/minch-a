import { timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";

const TELEGRAM_API = "https://api.telegram.org";
const MAX_MESSAGE_LENGTH = 4000;

export interface TelegramChat {
  id: number;
  type: string;
  first_name?: string;
  username?: string;
}

export interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
  language_code?: string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  text?: string;
  chat: TelegramChat;
  from?: TelegramUser;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
}

interface TelegramResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

export function telegramConfigured(): boolean {
  return Boolean(getEnv().TELEGRAM_BOT_TOKEN);
}

export function isWebhookAuthorized(secretHeader: string | null): boolean {
  const env = getEnv();
  const secret = env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) {
    // Local development convenience; production must set a webhook secret.
    return env.NODE_ENV !== "production";
  }
  if (!secretHeader) return false;
  const received = Buffer.from(secretHeader);
  const expected = Buffer.from(secret);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function isChatAllowed(chatId: number): boolean {
  const allowlist = getEnv().TELEGRAM_ALLOWED_CHAT_IDS;
  if (!allowlist.trim()) return true;
  return allowlist
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .includes(String(chatId));
}

async function callTelegram<T>(method: string, payload: unknown): Promise<T | undefined> {
  const token = getEnv().TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });

  const body = (await response.json().catch(() => null)) as TelegramResponse<T> | null;
  if (!body?.ok) {
    throw new Error(`Telegram ${method} failed: ${body?.description ?? response.status}`);
  }
  return body.result;
}

/** Splits long answers on word boundaries so Telegram's 4096-char limit is respected. */
export function chunkText(text: string, limit = MAX_MESSAGE_LENGTH): string[] {
  const normalized = text.trim();
  if (!normalized) return [];

  const chunks: string[] = [];
  let current = "";
  for (const part of normalized.split(/(\s+)/)) {
    if (current.length + part.length > limit && current.trim()) {
      chunks.push(current.trimEnd());
      current = part.trimStart();
    } else {
      current += part;
    }
    while (current.length > limit) {
      chunks.push(current.slice(0, limit));
      current = current.slice(limit);
    }
  }
  if (current.trim()) chunks.push(current.trimEnd());
  return chunks;
}

export async function sendChatAction(chatId: number, action = "typing"): Promise<void> {
  await callTelegram("sendChatAction", { chat_id: chatId, action });
}

export async function sendTelegramMessage(chatId: number, text: string): Promise<void> {
  for (const chunk of chunkText(text)) {
    await callTelegram("sendMessage", {
      chat_id: chatId,
      text: chunk,
      disable_web_page_preview: true,
    });
  }
}

export async function setTelegramWebhook(url: string): Promise<{ url?: string } | undefined> {
  const env = getEnv();
  const payload: Record<string, unknown> = {
    url,
    allowed_updates: ["message", "edited_message"],
    drop_pending_updates: true,
  };
  if (env.TELEGRAM_WEBHOOK_SECRET) payload.secret_token = env.TELEGRAM_WEBHOOK_SECRET;
  return callTelegram<{ url?: string }>("setWebhook", payload);
}
