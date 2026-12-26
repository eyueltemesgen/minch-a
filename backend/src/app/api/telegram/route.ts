import { NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import { detectLanguage, type UiLanguage } from "@/lib/language";
import { buildSystemPrompt } from "@/lib/prompt";
import { rateLimit } from "@/lib/rate-limit";
import { ProviderChainError, completeChat } from "@/lib/providers/router";
import {
  isChatAllowed,
  isWebhookAuthorized,
  sendChatAction,
  sendTelegramMessage,
  telegramConfigured,
  type TelegramMessage,
  type TelegramUpdate,
} from "@/lib/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const WELCOME = [
  "ሰላም! እኔ ምንጭ AI (Minch AI) ነኝ — የኢትዮጵያ ብልህነት ምንጭ።",
  "",
  "በአማርኛ፣ በአፋን ኦሮሞ፣ በትግርኛና በእንግሊዝኛ ጠይቁኝ። / Just send a message in Amharic, Afaan Oromoo, Tigrinya or English.",
  "",
  "Commands: /help",
].join("\n");

const HELP = [
  "Minch AI on Telegram",
  "",
  "• Send any question in Amharic, Afaan Oromoo, Tigrinya or English.",
  "• The reply language is detected automatically from your script.",
  "• Long answers arrive as several messages.",
  "",
  "Ethiopian knowledge, Grade 12 maths/science and coding questions are supported.",
].join("\n");

function languageFor(message: TelegramMessage): UiLanguage {
  return detectLanguage(message.text ?? "");
}

async function handleMessage(message: TelegramMessage): Promise<void> {
  const chatId = message.chat.id;
  const text = message.text?.trim();

  if (!text) {
    await sendTelegramMessage(chatId, "Please send a text message — /help for supported languages.");
    return;
  }

  const command = text.split(/\s+/)[0]?.toLowerCase();
  if (command === "/start") {
    await sendTelegramMessage(chatId, WELCOME);
    return;
  }
  if (command === "/help") {
    await sendTelegramMessage(chatId, HELP);
    return;
  }
  if (command === "/language" || command === "/lang") {
    await sendTelegramMessage(
      chatId,
      "Minch detects Amharic (አማርኛ) and Tigrinya (ትግርኛ) from the Ethiopic script, and answers English or Afaan Oromoo (Qubee) in the language you write.",
    );
    return;
  }

  const limit = rateLimit(`telegram:${chatId}`, getEnv().CHAT_RATE_LIMIT_PER_MINUTE);
  if (!limit.allowed) {
    await sendTelegramMessage(chatId, "ለአፍታ ይጠብቁ / Too many messages. Please wait a minute.");
    return;
  }

  const language = languageFor(message);
  await sendChatAction(chatId, "typing");

  const result = await completeChat(
    {
      messages: [
        { role: "system", content: buildSystemPrompt({ language, capabilities: [] }) },
        { role: "user", content: text.slice(0, 4000) },
      ],
      temperature: 0.6,
      maxTokens: 900,
    },
    "minch-1.0-flash",
  );

  await sendTelegramMessage(chatId, result.text);
}

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({
    ok: true,
    service: "minch-telegram",
    configured: telegramConfigured(),
    secretConfigured: Boolean(getEnv().TELEGRAM_WEBHOOK_SECRET),
    allowlistConfigured: Boolean(getEnv().TELEGRAM_ALLOWED_CHAT_IDS),
  });
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!telegramConfigured()) {
    return NextResponse.json(
      { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" },
      { status: 503 },
    );
  }

  if (!isWebhookAuthorized(request.headers.get("x-telegram-bot-api-secret-token"))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  const message = update.message ?? update.edited_message;
  if (!message?.chat?.id) {
    return NextResponse.json({ ok: true });
  }

  const chatId = message.chat.id;
  if (!isChatAllowed(chatId)) {
    await sendTelegramMessage(
      chatId,
      "Minch AI is not enabled for this chat yet. / Minch AI ለዚህ ውይይት አልነቃም።",
    ).catch((error: unknown) => console.error("[minch] telegram allowlist reply failed", error));
    return NextResponse.json({ ok: true });
  }

  try {
    await handleMessage(message);
  } catch (error) {
    console.error("[minch] telegram error:", error);
    const text =
      error instanceof ProviderChainError
        ? "Minch AI's model backend is offline right now. Please try again later. / የሞዴል አገልግሎቱ ለጊዜው አልተገኘም።"
        : "Something went wrong while answering. Please try again.";
    await sendTelegramMessage(chatId, text).catch(() => undefined);
  }

  return NextResponse.json({ ok: true });
}
