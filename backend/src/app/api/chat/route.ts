import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { finishExchange, startExchange } from "@/lib/conversation-store";
import { getEnv } from "@/lib/env";
import { UI_LANGUAGES } from "@/lib/language";
import { CAPABILITIES, buildSystemPrompt } from "@/lib/prompt";
import {
  buildKnowledgeAnswer,
  formatKnowledgeContext as formatLocalKnowledgeContext,
  searchLocalKnowledge,
} from "@/lib/devapi/local-knowledge";
import { detectLanguageHint } from "@/lib/devapi/text";
import { recordExchange } from "@/lib/devapi/memory";
import { clientKeyFromHeaders, rateLimit } from "@/lib/rate-limit";
import { formatKnowledgeContext, retrieveKnowledge } from "@/lib/rag";
import { SSE_HEADERS, sseEvent } from "@/lib/sse";
import {
  ProviderChainError,
  buildProviderConfigs,
  completeChat,
  streamChat,
} from "@/lib/providers/router";
import { MODEL_HINTS, type ChatMessage, type TokenUsage } from "@/lib/providers/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Label used when an answer comes from downloaded packs, not from a model. */
const OFFLINE_PROVIDER = "local_knowledge_offline";

const requestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(16_000),
      }),
    )
    .min(1)
    .max(40),
  conversationId: z.string().min(8).max(64).optional(),
  sessionId: z.string().min(8).max(100).optional(),
  model: z.enum(MODEL_HINTS).optional(),
  language: z.enum(UI_LANGUAGES).default("auto"),
  capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length).default([]),
  useKnowledge: z.boolean().default(false),
  stream: z.boolean().default(true),
  temperature: z.number().min(0).max(2).default(0.7),
  maxTokens: z.number().int().min(64).max(4096).default(450),
});

type ChatRequest = z.infer<typeof requestSchema>;

function describeError(error: unknown): {
  code: string;
  message: string;
  attempts?: { provider: string; message: string }[];
} {
  if (error instanceof ProviderChainError) {
    return {
      code: error.unconfigured ? "NO_PROVIDER" : "PROVIDER_FAILED",
      message: error.unconfigured
        ? "No inference provider is configured. Set MINCH_INFERENCE_URL (vLLM/Ollama) or FALLBACK_API_BASE_URL + FALLBACK_API_KEY."
        : "Minch could not reach a model provider. Please retry in a moment.",
      attempts: error.attempts,
    };
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { code: "TIMEOUT", message: "The model took too long to respond. Please try again." };
  }
  console.error("[minch] chat error:", error);
  return { code: "INTERNAL", message: "Unexpected error while generating the response." };
}

function errorResponse(error: unknown): NextResponse {
  const info = describeError(error);
  const status = info.code === "NO_PROVIDER" ? 503 : info.code === "INTERNAL" ? 500 : 502;
  return NextResponse.json({ error: info }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest): Promise<Response> {
  const limit = rateLimit(
    clientKeyFromHeaders(request.headers),
    getEnv().CHAT_RATE_LIMIT_PER_MINUTE,
  );
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Too many requests. Please slow down." } },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "INVALID_JSON", message: "Request body must be valid JSON." } },
      { status: 400 },
    );
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_REQUEST",
          message: "Invalid chat request.",
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      { status: 400 },
    );
  }

  const payload: ChatRequest = parsed.data;
  const lastUserMessage = [...payload.messages].reverse().find((message) => message.role === "user");
  if (!lastUserMessage) {
    return NextResponse.json(
      { error: { code: "INVALID_REQUEST", message: "At least one user message is required." } },
      { status: 400 },
    );
  }

  // Every failure path below can still answer from the bundled knowledge
  // shards; only give up when there is nothing to say.
  const localHits = await searchLocalKnowledge(lastUserMessage.content, {
    language:
      payload.language === "auto"
        ? detectLanguageHint(lastUserMessage.content)
        : payload.language,
    limit: 4,
  });
  const offlineAnswer = (): string => (localHits.length > 0 ? buildKnowledgeAnswer(localHits) : "");

  if (buildProviderConfigs().length === 0 && localHits.length === 0) {
    return errorResponse(new ProviderChainError([]));
  }

  const conversationId = payload.conversationId ?? randomUUID();
  const assistantMessageId = randomUUID();
  const startedAt = Date.now();

  let knowledgeContext = "";
  if (payload.useKnowledge || payload.capabilities.includes("deep-research")) {
    const hits = await retrieveKnowledge(lastUserMessage.content);
    if (hits.length > 0) {
      knowledgeContext = formatKnowledgeContext(hits);
    } else if (localHits.length > 0) {
      // Vector RAG needs an embedding endpoint; the offline shards do not.
      knowledgeContext = formatLocalKnowledgeContext(localHits);
    }
  }

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt({
        language: payload.language,
        capabilities: payload.capabilities,
        context: knowledgeContext || undefined,
      }),
    },
    ...payload.messages,
  ];

  void startExchange({
    sessionId: payload.sessionId,
    conversationId,
    language: payload.language,
    model: payload.model ?? "auto",
    provider: "pending",
    userText: lastUserMessage.content,
    userAgent: request.headers.get("user-agent"),
  });

  const generationRequest = {
    messages,
    temperature: payload.temperature,
    maxTokens: payload.maxTokens,
  };

  if (!payload.stream) {
    try {
      const result = await completeChat(
        {
          ...generationRequest,
          signal: AbortSignal.timeout(getEnv().GENERATION_TIMEOUT_MS),
        },
        payload.model,
      );
      const latencyMs = Date.now() - startedAt;
      void recordExchange({
        ts: new Date(startedAt).toISOString(),
        messageId: assistantMessageId,
        conversationId,
        question: lastUserMessage.content,
        answer: result.text,
        provider: result.provider.id,
        language: payload.language,
      });
      const persisted = await finishExchange({
        conversationId,
        messageId: assistantMessageId,
        text: result.text,
        model: result.model,
        provider: result.provider.id,
        latencyMs,
        usage: result.usage,
      });

      return NextResponse.json(
        {
          conversationId,
          messageId: assistantMessageId,
          text: result.text,
          provider: result.provider.id,
          model: result.model,
          usage: result.usage ?? null,
          finishReason: result.finishReason,
          latencyMs,
          persisted,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      const answer = offlineAnswer();
      if (!answer) {
        return errorResponse(error);
      }
      const latencyMs = Date.now() - startedAt;
      void recordExchange({
        ts: new Date(startedAt).toISOString(),
        messageId: assistantMessageId,
        conversationId,
        question: lastUserMessage.content,
        answer,
        provider: OFFLINE_PROVIDER,
        language: payload.language,
      });
      const persisted = await finishExchange({
        conversationId,
        messageId: assistantMessageId,
        text: answer,
        model: "local-knowledge",
        provider: OFFLINE_PROVIDER,
        latencyMs,
      });
      return NextResponse.json(
        {
          conversationId,
          messageId: assistantMessageId,
          text: answer,
          provider: OFFLINE_PROVIDER,
          model: "local-knowledge",
          usage: null,
          finishReason: "stop",
          latencyMs,
          persisted,
          degraded: describeError(error).code,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(sseEvent(event, data)));
      };

      send("ready", {
        conversationId,
        messageId: assistantMessageId,
        language: payload.language,
      });

      const timeoutSignal = AbortSignal.timeout(getEnv().GENERATION_TIMEOUT_MS);
      const signal = request.signal
        ? AbortSignal.any([request.signal, timeoutSignal])
        : timeoutSignal;

      let text = "";
      let providerId = "";
      let model = payload.model ?? "";
      let usage: TokenUsage | undefined;
      let metaSent = false;

      try {
        for await (const chunk of streamChat(
          { ...generationRequest, signal },
          payload.model,
        )) {
          if (!metaSent) {
            metaSent = true;
            providerId = chunk.provider.id;
            model = chunk.model;
            send("meta", {
              provider: chunk.provider.id,
              providerLabel: chunk.provider.label,
              model: chunk.model,
            });
          }
          if (chunk.delta.usage) usage = chunk.delta.usage;
          if (chunk.delta.text) {
            text += chunk.delta.text;
            send("delta", { text: chunk.delta.text });
          }
        }

        if (!text.trim()) {
          throw new ProviderChainError([
            { provider: providerId || "unknown", message: "empty completion" },
          ]);
        }

        const latencyMs = Date.now() - startedAt;
        void recordExchange({
          ts: new Date(startedAt).toISOString(),
          messageId: assistantMessageId,
          conversationId,
          question: lastUserMessage.content,
          answer: text,
          provider: providerId,
          language: payload.language,
        });
        const persisted = await finishExchange({
          conversationId,
          messageId: assistantMessageId,
          text,
          model,
          provider: providerId,
          latencyMs,
          usage,
        });

        send("done", {
          conversationId,
          messageId: assistantMessageId,
          provider: providerId,
          model,
          usage: usage ?? null,
          latencyMs,
          persisted,
        });
      } catch (error) {
        if (request.signal.aborted) return;

        const answer = offlineAnswer();
        if (!text.trim() && answer) {
          const latencyMs = Date.now() - startedAt;
          send("meta", {
            provider: OFFLINE_PROVIDER,
            providerLabel: "Offline knowledge packs",
            model: "local-knowledge",
          });
          for (const piece of answer.match(/[\s\S]{1,400}/g) ?? []) {
            send("delta", { text: piece });
          }
          void recordExchange({
            ts: new Date(startedAt).toISOString(),
            messageId: assistantMessageId,
            conversationId,
            question: lastUserMessage.content,
            answer,
            provider: OFFLINE_PROVIDER,
            language: payload.language,
          });
          const persisted = await finishExchange({
            conversationId,
            messageId: assistantMessageId,
            text: answer,
            model: "local-knowledge",
            provider: OFFLINE_PROVIDER,
            latencyMs,
          });
          send("done", {
            conversationId,
            messageId: assistantMessageId,
            provider: OFFLINE_PROVIDER,
            model: "local-knowledge",
            usage: null,
            latencyMs,
            persisted,
            degraded: describeError(error).code,
          });
          return;
        }

        send("error", describeError(error));
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          // Client disconnected first; nothing to close.
        }
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}
