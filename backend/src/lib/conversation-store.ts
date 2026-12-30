import { databaseConfigured, prisma } from "@/lib/prisma";
import { toDbLanguage, type UiLanguage } from "@/lib/language";
import { titleFromPrompt } from "@/lib/prompt";
import type { TokenUsage } from "@/lib/providers/types";

const DB_TIMEOUT_MS = 2500;

let warned = false;

function warnOnce(error: unknown): void {
  if (warned) return;
  warned = true;
  console.warn(
    "[minch] Database unavailable — chats will stream but not be persisted.",
    error instanceof Error ? error.message : error,
  );
}

/** Keeps a slow/unreachable database from stalling the chat response. */
function withTimeout<T>(promise: Promise<T>, ms = DB_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("database timeout")), ms);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface StartExchangeInput {
  sessionId?: string;
  conversationId: string;
  language: UiLanguage;
  model: string;
  provider: string;
  userText: string;
  userAgent?: string | null;
}

async function ensureSession(
  sessionId: string,
  language: UiLanguage,
  userAgent?: string | null,
): Promise<void> {
  await prisma.session.upsert({
    where: { id: sessionId },
    update: { language: toDbLanguage(language) },
    create: {
      id: sessionId,
      language: toDbLanguage(language),
      userAgent: userAgent?.slice(0, 512) ?? null,
    },
  });
}

/** Fire-and-forget: never block or fail the streaming response. */
export async function startExchange(input: StartExchangeInput): Promise<void> {
  if (!databaseConfigured || !input.sessionId) return;

  try {
    await withTimeout(ensureSession(input.sessionId, input.language, input.userAgent));

    const existing = await withTimeout(
      prisma.conversation.findFirst({
        where: { id: input.conversationId, sessionId: input.sessionId },
        select: { id: true },
      }),
    );

    if (existing) {
      await withTimeout(
        prisma.conversation.update({
          where: { id: existing.id },
          data: {
            language: toDbLanguage(input.language),
            model: input.model,
            provider: input.provider,
          },
        }),
      );
    } else {
      await withTimeout(
        prisma.conversation.create({
          data: {
            id: input.conversationId,
            sessionId: input.sessionId,
            title: titleFromPrompt(input.userText),
            model: input.model,
            provider: input.provider,
            language: toDbLanguage(input.language),
          },
        }),
      );
    }

    await withTimeout(
      prisma.message.create({
        data: {
          conversationId: input.conversationId,
          role: "USER",
          content: input.userText,
        },
      }),
    );
  } catch (error) {
    warnOnce(error);
  }
}

export interface FinishExchangeInput {
  conversationId: string;
  messageId: string;
  text: string;
  model: string;
  provider: string;
  latencyMs: number;
  usage?: TokenUsage;
}

/** Returns true when the assistant message was persisted. */
export async function finishExchange(input: FinishExchangeInput): Promise<boolean> {
  if (!databaseConfigured || !input.text.trim()) return false;

  try {
    await withTimeout(
      prisma.message.create({
        data: {
          id: input.messageId,
          conversationId: input.conversationId,
          role: "ASSISTANT",
          content: input.text,
          model: input.model,
          provider: input.provider,
          latencyMs: input.latencyMs,
          promptTokens: input.usage?.promptTokens,
          completionTokens: input.usage?.completionTokens,
        },
      }),
    );
    await withTimeout(
      prisma.conversation.update({
        where: { id: input.conversationId },
        data: {
          updatedAt: new Date(),
          model: input.model,
          provider: input.provider,
        },
      }),
    );
    return true;
  } catch (error) {
    warnOnce(error);
    return false;
  }
}

export interface FeedbackInput {
  conversationId: string;
  messageId?: string;
  sessionId?: string;
  rating: "up" | "down";
  language: UiLanguage;
  comment?: string;
  /** Sent by the web client; recovered from the conversation when absent. */
  promptText?: string;
  responseText?: string;
  model?: string;
  provider?: string;
}

/** Stores a thumbs up/down pair for future preference (DPO) training. */
export async function storeFeedback(input: FeedbackInput): Promise<{ stored: boolean; id?: string }> {
  if (!databaseConfigured) return { stored: false };

  try {
    const conversation = await withTimeout(
      prisma.conversation.findUnique({
        where: { id: input.conversationId },
        select: { id: true },
      }),
    );
    if (!conversation) return { stored: false };

    let messageId = input.messageId;
    let promptText = input.promptText?.slice(0, 8000);
    let responseText = input.responseText?.slice(0, 8000);
    let model = input.model;
    let provider = input.provider;

    if (messageId) {
      const message = await withTimeout(
        prisma.message.findFirst({
          where: { id: messageId, conversationId: input.conversationId },
          select: { id: true, role: true, content: true, model: true, provider: true, createdAt: true },
        }),
      );
      if (!message) {
        messageId = undefined;
      } else {
        // The rated message is the answer; the prompt is the user turn just
        // before it. Snapshot both so the training pair cannot drift later.
        if (!responseText && message.role === "ASSISTANT") {
          responseText = message.content.slice(0, 8000);
        }
        model = model ?? message.model ?? undefined;
        provider = provider ?? message.provider ?? undefined;
        if (!promptText) {
          const question = await withTimeout(
            prisma.message.findFirst({
              where: {
                conversationId: input.conversationId,
                role: "USER",
                createdAt: { lte: message.createdAt },
              },
              orderBy: { createdAt: "desc" },
              select: { content: true },
            }),
          );
          promptText = question?.content.slice(0, 8000);
        }
      }
    }

    const feedback = await withTimeout(
      prisma.feedback.create({
        data: {
          conversationId: input.conversationId,
          messageId,
          sessionId: input.sessionId,
          language: toDbLanguage(input.language),
          rating: input.rating === "up" ? "UP" : "DOWN",
          comment: input.comment?.slice(0, 2000),
          promptText,
          responseText,
          model: model?.slice(0, 120),
          provider: provider?.slice(0, 40),
        },
      }),
    );
    return { stored: true, id: feedback.id };
  } catch (error) {
    warnOnce(error);
    return { stored: false };
  }
}

export async function databasePing(): Promise<boolean> {
  if (!databaseConfigured) return false;
  try {
    await withTimeout(prisma.$queryRaw`SELECT 1`, 1500);
    return true;
  } catch {
    return false;
  }
}
