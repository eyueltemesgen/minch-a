import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { finishExchange, startExchange } from "@/lib/conversation-store";
import { getEnv } from "@/lib/env";
import { UI_LANGUAGES } from "@/lib/language";
import { CAPABILITIES, buildSystemPrompt } from "@/lib/prompt";
import {
  buildCrossLanguageNote,
  buildNoMatchAnswer,
  suggestFromHits,
  suggestLocalTopics,
  buildKnowledgeAnswer,
  formatKnowledgeContext as formatLocalKnowledgeContext,
  searchLocalKnowledge,
} from "@/lib/devapi/local-knowledge";
import {
  buildIdentityAnswer,
  buildSmallTalkAnswer,
  detectLanguageHint,
  isIdentityQuestion,
  isSmallTalk,
} from "@/lib/devapi/text";
import { recordExchange, recordUnanswered } from "@/lib/devapi/memory";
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
const NO_MATCH_PROVIDER = "local_knowledge_nomatch";
/** Minimum title coverage for a hit to be worth showing the model. */
const MIN_GROUNDING_COVERAGE = 0.05;

/** Thrown to answer from knowledge on purpose, not because a provider failed. */
class KnowledgeFirst extends Error {}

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
        ? "No inference provider is configured. Set SELF_HOSTED_LLM_URL to our own llama.cpp/vLLM/Ollama server."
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
  const queryLanguage =
    payload.language === "auto" ? detectLanguageHint(lastUserMessage.content) : payload.language;
  let localHits = await searchLocalKnowledge(lastUserMessage.content, {
    language: queryLanguage,
    limit: 4,
  });
  if (localHits.length === 0 && payload.language === "auto") {
    // A wrong guess about the language must not cost the answer.
    localHits = await searchLocalKnowledge(lastUserMessage.content, { language: "auto", limit: 4 });
  }
  const answerLanguage = localHits[0]?.language ?? queryLanguage;
  const offlineAnswer = (): string => {
    // A configured-but-unreachable model is an outage, not an invitation to
    // quote a pack: answer the identity question or return nothing so the
    // caller reports the failure. Only a build with no provider at all is
    // meant to answer from the packs.
    if (localHits.length === 0 || !relevant || hasProvider) {
      return identityPrefix;
    }
    const body = buildKnowledgeAnswer(localHits.slice(0, 2));
    // Never switch languages silently: say where the answer came from.
    const text =
      answerLanguage === queryLanguage
        ? body
        : `${buildCrossLanguageNote(queryLanguage, answerLanguage)}\n\n${body}`;
    return [identityPrefix, text].filter(Boolean).join("\n\n");
  };
  const env = getEnv();
  const hasProvider = buildProviderConfigs().length > 0;
  const topHit = localHits[0];
  // Score alone is not enough: "Who won the 2018 World Cup final?" scored 3 by
  // matching the word "cup" in an Ethiopian Cup article. Require the title to
  // carry at least half of the question's terms.
  // "ሰላም! እንዴት ነህ?" matches the article about peace, so a courtesy is not a
  // knowledge question: let the model answer it, and never quote Wikipedia.
  const smallTalk = isSmallTalk(lastUserMessage.content);
  // Knowledge-first is an offline mode, not a shortcut. While a model is
  // configured it always writes the answer, with the same hits as grounding;
  // quoting Wikipedia instead of generating is what produced raw dumps.
  const relevant = (topHit?.coverage ?? 0) >= 0.6 && topHit?.keyMatched === true;
  const answerFromKnowledge = !hasProvider && !smallTalk && env.MINCH_KNOWLEDGE_FIRST && relevant;
  // "ስምህ ማን ነው?" must never be swallowed by a knowledge answer. The model is
  // told to introduce itself first; offline, this line does it.
  const identityPrefix = isIdentityQuestion(lastUserMessage.content)
    ? buildIdentityAnswer(queryLanguage)
    : "";

  const conversationId = payload.conversationId ?? randomUUID();
  const assistantMessageId = randomUUID();
  const startedAt = Date.now();

  if (!hasProvider && smallTalk) {
    const answer = [identityPrefix, buildSmallTalkAnswer(queryLanguage)].filter(Boolean).join("\n\n");
    const payloadOut = {
      conversationId,
      messageId: assistantMessageId,
      text: answer,
      provider: "small_talk",
      model: "minch",
      usage: null,
      finishReason: "stop",
      latencyMs: Date.now() - startedAt,
      unanswered: false,
      suggestions: [],
    };
    if (!payload.stream) {
      return NextResponse.json(payloadOut, { headers: { "Cache-Control": "no-store" } });
    }
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(sseEvent("ready", { conversationId, messageId: assistantMessageId, language: queryLanguage })));
        controller.enqueue(encoder.encode(sseEvent("meta", { provider: "small_talk", providerLabel: "Minch", model: "minch" })));
        controller.enqueue(encoder.encode(sseEvent("delta", { text: answer })));
        controller.enqueue(encoder.encode(sseEvent("done", { ...payloadOut, persisted: false })));
        controller.close();
      },
    });
    return new Response(body, { headers: SSE_HEADERS });
  }

  if (!hasProvider && !answerFromKnowledge) {
    // Partial token hits are better suggestions than character trigrams, but a
    // bare year or an unrelated biography is noise: require real title coverage.
    const partial = await suggestFromHits(localHits, lastUserMessage.content, 3);
    const suggestions = partial.length > 0 ? partial : await suggestLocalTopics(lastUserMessage.content, 3);
    const answer = [identityPrefix, buildNoMatchAnswer(queryLanguage, suggestions)].filter(Boolean).join("\n\n");
    const latencyMs = Date.now() - startedAt;
    const payloadOut = {
      conversationId,
      messageId: assistantMessageId,
      text: answer,
      provider: NO_MATCH_PROVIDER,
      model: "local-knowledge",
      usage: null,
      finishReason: "no_match",
      latencyMs,
      unanswered: true,
      suggestions,
    };
    void recordUnanswered({
      ts: new Date(startedAt).toISOString(),
      messageId: assistantMessageId,
      conversationId,
      question: lastUserMessage.content,
      language: queryLanguage,
      suggestions: suggestions.map(({ id, title }) => ({ id, title })),
    });

    if (!payload.stream) {
      return NextResponse.json(payloadOut, { headers: { "Cache-Control": "no-store" } });
    }

    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: string, data: unknown) =>
          controller.enqueue(encoder.encode(sseEvent(event, data)));
        send("ready", {
          conversationId,
          messageId: assistantMessageId,
          language: payload.language,
        });
        send("meta", {
          provider: NO_MATCH_PROVIDER,
          providerLabel: "Offline knowledge packs",
          model: "local-knowledge",
        });
        for (const piece of answer.match(/[\s\S]{1,400}/g) ?? []) {
          send("delta", { text: piece });
        }
        send("done", payloadOut);
        controller.close();
      },
    });
    return new Response(body, { headers: SSE_HEADERS });
  }

  // A hit that shares one word with the question is worse than no context:
  // "ስምህ ማን ነው?" matched an article about the Lord's Prayer, and the model
  // answered from it. Keep only hits whose title carries the question's terms.
  const groundingHits = localHits
    .filter((hit) => (hit.coverage ?? 0) >= MIN_GROUNDING_COVERAGE)
    .slice(0, 3);
  let knowledgeContext = "";
  if (!smallTalk && (payload.useKnowledge || payload.capabilities.includes("deep-research"))) {
    const hits = await retrieveKnowledge(lastUserMessage.content);
    if (hits.length > 0) {
      knowledgeContext = formatKnowledgeContext(hits);
    } else if (groundingHits.length > 0) {
      // Vector RAG needs an embedding endpoint; the offline shards do not.
      knowledgeContext = formatLocalKnowledgeContext(groundingHits, env.MINCH_GROUNDING_MAX_CHARS);
    }
  }
  if (!smallTalk && !knowledgeContext && groundingHits.length > 0) {
    // Hand the self-hosted model the Ethiopian entries we just matched: it
    // answers in the asker's language, grounded in the corpus it can cite.
    knowledgeContext = formatLocalKnowledgeContext(groundingHits, env.MINCH_GROUNDING_MAX_CHARS);
  }

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt({
        language: payload.language,
        capabilities: payload.capabilities,
        context: knowledgeContext || undefined,
        identityIntroduced: Boolean(identityPrefix),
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
      if (answerFromKnowledge) {
        throw new KnowledgeFirst();
      }
      const result = await completeChat(
        {
          ...generationRequest,
          signal: AbortSignal.timeout(getEnv().GENERATION_TIMEOUT_MS),
        },
        payload.model,
      );
      const latencyMs = Date.now() - startedAt;
      const answerText = [identityPrefix, result.text].filter(Boolean).join("\n\n");
      void recordExchange({
        ts: new Date(startedAt).toISOString(),
        messageId: assistantMessageId,
        conversationId,
        question: lastUserMessage.content,
        answer: answerText,
        provider: result.provider.id,
        language: payload.language,
      });
      const persisted = await finishExchange({
        conversationId,
        messageId: assistantMessageId,
        text: answerText,
        model: result.model,
        provider: result.provider.id,
        latencyMs,
        usage: result.usage,
      });

      return NextResponse.json(
        {
          conversationId,
          messageId: assistantMessageId,
          text: answerText,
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
          answerLanguage,
          usage: null,
          finishReason: "stop",
          latencyMs,
          persisted,
          ...(error instanceof KnowledgeFirst ? {} : { degraded: describeError(error).code }),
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
      if (identityPrefix) {
        send("delta", { text: `${identityPrefix}\n\n` });
      }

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
        // Thrown inside the try so the knowledge answer streams through the
        // catch below; outside it the stream dies as "failed to pipe response".
        if (answerFromKnowledge) {
          throw new KnowledgeFirst();
        }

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
        const answerText = [identityPrefix, text].filter(Boolean).join("\n\n");
        void recordExchange({
          ts: new Date(startedAt).toISOString(),
          messageId: assistantMessageId,
          conversationId,
          question: lastUserMessage.content,
          answer: answerText,
          provider: providerId,
          language: payload.language,
        });
        const persisted = await finishExchange({
          conversationId,
          messageId: assistantMessageId,
          text: answerText,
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
            answerLanguage,
            usage: null,
            latencyMs,
            persisted,
            ...(error instanceof KnowledgeFirst ? {} : { degraded: describeError(error).code }),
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
