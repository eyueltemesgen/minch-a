/**
 * POST /api/v1/chat/completions — OpenAI-compatible entry point for developers.
 *
 * Auth: `Authorization: Bearer minch_live_...` (or a static beta key).
 * Quotas: per-plan daily request limit plus a per-minute rate limit.
 *
 * Grounding order:
 *   1. `knowledge_first: true` and a local knowledge hit → answer offline,
 *      without touching a GPU node at all.
 *   2. Otherwise the model answers with the knowledge passages injected as
 *      context, so it may paraphrase but not contradict them.
 *   3. If every compute node is unreachable, fall back to the same extractive
 *      knowledge answer, labelled `local_knowledge_offline`.
 */

import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateApiKey, consumeQuota, recordUsage } from "@/lib/devapi/keys";
import { recordRequestLog } from "@/lib/devapi/usage-log";
import {
  buildCrossLanguageNote,
  buildNoMatchAnswer,
  suggestFromHits,
  suggestLocalTopics,
  buildKnowledgeAnswer,
  type TopicSuggestion,
  formatKnowledgeContext,
  searchLocalKnowledge,
  type LocalHit,
} from "@/lib/devapi/local-knowledge";
import { recordUnanswered } from "@/lib/devapi/memory";
import { getPlan } from "@/lib/devapi/plans";
import { detectLanguageHint, isSmallTalk } from "@/lib/devapi/text";
import { buildSystemPrompt, CAPABILITIES, type Capability } from "@/lib/prompt";
import { getEnv } from "@/lib/env";
import { ProviderChainError, buildProviderConfigs, completeChat, streamChat } from "@/lib/providers/router";
import { MODEL_HINTS, type ChatMessage, type ModelHint } from "@/lib/providers/types";
import { rateLimit } from "@/lib/rate-limit";
import { SSE_DONE, SSE_HEADERS, sseData, sseEvent } from "@/lib/sse";
import type { UiLanguage } from "@/lib/language";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const OFFLINE_PROVIDER = "local_knowledge_offline";

const bodySchema = z.object({
  model: z.string().trim().min(1).max(80).default("minch-1.0-pro"),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant"]),
        content: z.string().min(1).max(16_000),
      }),
    )
    .min(1)
    .max(64),
  stream: z.boolean().default(false),
  temperature: z.number().min(0).max(2).default(0.6),
  max_tokens: z.number().int().min(16).max(8192).optional(),
  language: z.enum(["auto", "am", "om", "ti", "en"]).default("auto"),
  capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length).default([]),
  knowledge_first: z.boolean().default(false),
});

type Body = z.infer<typeof bodySchema>;

function openAiError(code: string, message: string, status: number, type = "invalid_request_error") {
  return NextResponse.json(
    { error: { message, type, code } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function lastUserMessage(messages: ChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user") {
      return message.content;
    }
  }
  return "";
}

function resolveLanguage(requested: Body["language"], userText: string): UiLanguage {
  if (requested !== "auto") {
    return requested;
  }
  return detectLanguageHint(userText);
}

function modelHintFor(model: string): ModelHint | undefined {
  return (MODEL_HINTS as readonly string[]).includes(model) ? (model as ModelHint) : undefined;
}

function withGrounding(body: Body, language: UiLanguage, hits: LocalHit[]): ChatMessage[] {
  const existingSystem = body.messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  const context = formatKnowledgeContext(hits, getEnv().MINCH_GROUNDING_MAX_CHARS);
  const system = buildSystemPrompt({
    language,
    capabilities: body.capabilities as Capability[],
    context: existingSystem || undefined,
  });
  const grounding = context ? `${system}\n\n${context}` : system;
  const conversation = body.messages.filter((message) => message.role !== "system");

  return [{ role: "system", content: grounding }, ...conversation];
}

function completionPayload(options: {
  id: string;
  created: number;
  model: string;
  content: string;
  finishReason: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  provider: string;
  hits: LocalHit[];
  language: UiLanguage;
  answerLanguage?: string;
  suggestions?: TopicSuggestion[];
  reason?: string;
}) {
  return {
    id: options.id,
    object: "chat.completion",
    created: options.created,
    model: options.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: options.content },
        finish_reason: options.finishReason,
      },
    ],
    usage: {
      prompt_tokens: options.usage.promptTokens,
      completion_tokens: options.usage.completionTokens,
      total_tokens: options.usage.totalTokens,
    },
    minch: {
      provider: options.provider,
      reason: options.reason,
      language: options.language,
      answer_language: options.answerLanguage,
      knowledge_hits: options.hits.map((hit) => ({ id: hit.id, title: hit.title, score: hit.score })),
      ...(options.suggestions?.length ? { suggestions: options.suggestions } : {}),
    },
  };
}

function chunkPayload(options: {
  id: string;
  created: number;
  model: string;
  delta: Record<string, unknown>;
  finishReason: string | null;
  minch?: Record<string, unknown>;
}) {
  return {
    id: options.id,
    object: "chat.completion.chunk",
    created: options.created,
    model: options.model,
    choices: [{ index: 0, delta: options.delta, finish_reason: options.finishReason }],
    ...(options.minch ? { minch: options.minch } : {}),
  };
}

function sseStream(
  chunks: AsyncIterable<string>,
  onDone: () => Promise<void>,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Stream failed";
        controller.enqueue(
          encoder.encode(sseEvent("error", { error: { message, code: "stream_error" } })),
        );
      } finally {
        try {
          await onDone();
        } catch {
          // Usage accounting must never break the stream close.
        }
        controller.enqueue(encoder.encode(SSE_DONE));
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}

export async function POST(request: NextRequest): Promise<Response> {
  const startedAt = Date.now();
  const header = request.headers.get("authorization") ?? "";
  const rawKey = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim() ?? "";
  if (!rawKey) {
    return openAiError(
      "missing_api_key",
      "Provide an API key: Authorization: Bearer minch_live_...",
      401,
      "authentication_error",
    );
  }

  const record = await authenticateApiKey(rawKey);
  if (!record) {
    return openAiError("invalid_api_key", "That API key is not valid or has been revoked.", 401, "authentication_error");
  }

  const plan = getPlan(record.plan);
  const limit = rateLimit(`devapi:${record.id}`, plan.rpmLimit);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { message: `Rate limit of ${plan.rpmLimit} requests/minute exceeded.`, type: "rate_limit_error", code: "rate_limited" } },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(limit.retryAfterSeconds),
        },
      },
    );
  }

  let body: Body;
  try {
    body = bodySchema.parse(await request.json());
  } catch (error) {
    const message = error instanceof z.ZodError ? (error.issues[0]?.message ?? "Invalid body") : "Invalid JSON body";
    return openAiError("invalid_body", message, 400);
  }

  const quota = await consumeQuota(record);
  if (!quota.allowed) {
    await recordRequestLog({
      apiKeyId: record.id,
      accountId: record.accountId,
      model: body.model,
      provider: "none",
      latencyMs: Date.now() - startedAt,
      status: 429,
      errorCode: "quota_exceeded",
    });
    return NextResponse.json(
      {
        error: {
          message: quota.reason ?? "Daily quota exhausted.",
          type: "quota_exceeded",
          code: "daily_quota_exceeded",
        },
        quota,
      },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    );
  }

  const messages = body.messages as ChatMessage[];
  const userText = lastUserMessage(messages);
  const language = resolveLanguage(body.language, userText);
  const hits = userText ? await searchLocalKnowledge(userText, { language, limit: 4 }) : [];
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const model = body.model;
  const maxTokens = Math.min(body.max_tokens ?? 1024, plan.maxTokensPerRequest);
  const logRequest = (input: {
    status: number;
    provider: string;
    promptTokens?: number;
    completionTokens?: number;
    errorCode?: string | null;
    streamed?: boolean;
  }): Promise<void> =>
    recordRequestLog({
      apiKeyId: record.id,
      accountId: record.accountId,
      model,
      provider: input.provider,
      language,
      promptTokens: input.promptTokens ?? 0,
      completionTokens: input.completionTokens ?? 0,
      latencyMs: Date.now() - startedAt,
      status: input.status,
      knowledgeHit: hits.length > 0,
      streamed: input.streamed ?? body.stream,
      errorCode: input.errorCode ?? null,
    });

  const answerLanguage = hits[0]?.language ?? language;
  // A partial hit is not an answer: same coverage/key-term bar as /api/chat.
  const smallTalk = isSmallTalk(userText);
  const confident =
    !smallTalk && hits.length > 0 && (hits[0]?.coverage ?? 0) >= 0.6 && hits[0]?.keyMatched === true;
  const offline = async (reason: string, suggestions: TopicSuggestion[] = []): Promise<Response> => {
    const content = confident
      ? answerLanguage === language
        ? buildKnowledgeAnswer(hits)
        : `${buildCrossLanguageNote(language, answerLanguage)}\n\n${buildKnowledgeAnswer(hits)}`
      : buildNoMatchAnswer(language, suggestions);
    // A provider outage is logged as 503 even though the caller receives a
    // usable offline answer: the error rate must reflect the outage.
    const degraded = reason === "provider_unavailable";
    await logRequest({
      status: degraded ? 503 : 200,
      provider: OFFLINE_PROVIDER,
      errorCode: degraded ? "provider_unavailable" : null,
    });
    if (!body.stream) {
      await recordUsage(record, { knowledgeHits: hits.length });
      return NextResponse.json(
        completionPayload({
          id,
          created,
          model,
          content,
          finishReason: "stop",
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          provider: OFFLINE_PROVIDER,
          hits,
          language,
          answerLanguage: hits.length > 0 ? answerLanguage : undefined,
          suggestions,
          reason,
        }),
        { headers: { "Cache-Control": "no-store", "X-Minch-Provider": OFFLINE_PROVIDER, "X-Minch-Reason": reason } },
      );
    }

    async function* offlineChunks(): AsyncGenerator<string> {
      yield sseData(chunkPayload({ id, created, model, delta: { role: "assistant" }, finishReason: null }));
      for (const piece of content.match(/[\s\S]{1,180}/g) ?? []) {
        yield sseData(chunkPayload({ id, created, model, delta: { content: piece }, finishReason: null }));
      }
      yield sseData(
        chunkPayload({
          id,
          created,
          model,
          delta: {},
          finishReason: "stop",
          minch: {
            provider: OFFLINE_PROVIDER,
            reason,
            knowledge_hits: hits.length,
            language,
            answer_language: hits.length > 0 ? answerLanguage : undefined,
            suggestions,
          },
        }),
      );
    }

    return sseStream(offlineChunks(), () => recordUsage(record, { knowledgeHits: hits.length }));
  };

  // Knowledge-first is an offline mode, not a shortcut: with a model configured
  // the hits become grounding and the model writes the answer.
  const hasProvider = buildProviderConfigs().length > 0;
  if (body.knowledge_first && confident && !hasProvider) {
    return offline("knowledge_first");
  }

  // Same no-match contract as /api/chat, but only when no model can answer.
  if (!confident && !hasProvider) {
    const partial = await suggestFromHits(hits, userText, 3);
    const suggestions = partial.length > 0 ? partial : await suggestLocalTopics(userText, 3);
    if (userText) {
      void recordUnanswered({
        ts: new Date().toISOString(),
        messageId: id,
        conversationId: id,
        question: userText,
        language,
        suggestions: suggestions.map(({ id: suggestionId, title }) => ({ id: suggestionId, title })),
      });
    }
    return offline("no_match", suggestions);
  }

  const grounded = smallTalk ? body.messages : withGrounding(body, language, hits);
  const generation = {
    messages: grounded,
    temperature: body.temperature,
    maxTokens,
    signal: AbortSignal.timeout(55_000),
  };
  const hint = modelHintFor(model);

  if (!body.stream) {
    try {
      const result = await completeChat(generation, hint);
      void recordUsage(record, {
        tokens: result.usage?.totalTokens ?? 0,
        knowledgeHits: hits.length,
        computeCalls: 1,
      });
      await logRequest({
        status: 200,
        provider: result.provider.id,
        promptTokens: result.usage?.promptTokens,
        completionTokens: result.usage?.completionTokens,
      });
      return NextResponse.json(
        completionPayload({
          id,
          created,
          model: result.model,
          content: result.text,
          finishReason: result.finishReason ?? "stop",
          usage: result.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          provider: result.provider.id,
          hits,
          language,
        }),
        { headers: { "Cache-Control": "no-store", "X-Minch-Provider": result.provider.id } },
      );
    } catch (error) {
      if (error instanceof ProviderChainError) {
        return offline("provider_unavailable");
      }
      console.error("[minch] v1 completion error:", error);
      return openAiError("internal_error", "Unexpected error while generating the response.", 500, "server_error");
    }
  }

  let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let providerSeen = "";

  async function* modelChunks(): AsyncGenerator<string> {
    yield sseData(chunkPayload({ id, created, model, delta: { role: "assistant" }, finishReason: null }));
    try {
      for await (const chunk of streamChat(generation, hint)) {
        providerSeen = chunk.provider.id;
        if (chunk.delta.usage) {
          usage = chunk.delta.usage;
        }
        if (chunk.delta.text) {
          yield sseData(
            chunkPayload({ id, created, model: chunk.model, delta: { content: chunk.delta.text }, finishReason: null }),
          );
        }
        if (chunk.delta.finishReason) {
          yield sseData(
            chunkPayload({
              id,
              created,
              model: chunk.model,
              delta: {},
              finishReason: chunk.delta.finishReason,
              minch: { provider: chunk.provider.id, knowledge_hits: hits.length, language },
            }),
          );
        }
      }
    } catch (error) {
      if (error instanceof ProviderChainError) {
        // Nothing was streamed yet: degrade to the offline knowledge answer.
        const content = hits.length
          ? buildKnowledgeAnswer(hits)
          : "The Minch inference nodes are unreachable right now. Please retry shortly.";
        for (const piece of content.match(/[\s\S]{1,180}/g) ?? []) {
          yield sseData(chunkPayload({ id, created, model, delta: { content: piece }, finishReason: null }));
        }
        yield sseData(
          chunkPayload({
            id,
            created,
            model,
            delta: {},
            finishReason: "stop",
            minch: { provider: OFFLINE_PROVIDER, reason: "provider_unavailable", knowledge_hits: hits.length },
          }),
        );
        return;
      }
      throw error;
    }
  }

  return sseStream(modelChunks(), async () => {
    await recordUsage(record, {
      tokens: usage.totalTokens,
      knowledgeHits: hits.length,
      computeCalls: 1,
    });
    await logRequest({
      status: 200,
      provider: providerSeen || "self-hosted",
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
    });
  });
}

/** CORS preflight, so a browser app on any origin can call the API. */
export async function OPTIONS(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Max-Age": "86400",
    },
  });
}

/** Advertises the endpoint in browsers/curl; OpenAI clients ignore it. */
export async function GET(): Promise<Response> {
  return NextResponse.json(
    {
      endpoint: "/api/v1/chat/completions",
      method: "POST",
      auth: "Authorization: Bearer <minch_key>",
      docs: "See backend/README or /api/plans for tiers.",
    },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
