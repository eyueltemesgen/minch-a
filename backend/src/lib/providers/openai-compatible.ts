import {
  ProviderError,
  type CompletionResult,
  type FinishReason,
  type GenerationRequest,
  type ProviderAdapter,
  type ProviderConfig,
  type StreamDelta,
  type TokenUsage,
} from "./types";

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

interface RawChoice {
  delta?: { content?: unknown };
  message?: { content?: unknown };
  finish_reason?: string | null;
}

interface RawCompletion {
  choices?: RawChoice[];
  usage?: RawUsage;
  error?: { message?: string };
}

const FINISH_REASONS: Record<string, FinishReason> = {
  stop: "stop",
  length: "length",
  content_filter: "content_filter",
  tool_calls: "tool_calls",
};

/** Accepts `host`, `host/`, `host/v1` and returns an `/v1` base URL. */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Empty inference base URL");
  return /\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

export function endpointFor(baseUrl: string, path: string): string {
  return `${normalizeBaseUrl(baseUrl)}${path.startsWith("/") ? path : `/${path}`}`;
}

function normalizeUsage(usage: RawUsage | undefined): TokenUsage | undefined {
  if (!usage) return undefined;
  const promptTokens = usage.prompt_tokens ?? 0;
  const completionTokens = usage.completion_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage.total_tokens ?? promptTokens + completionTokens,
  };
}

export function extractContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          const text = (part as { text?: unknown }).text;
          return typeof text === "string" ? text : "";
        }
        return "";
      })
      .join("");
  }
  return "";
}

function normalizeFinishReason(reason: string | null | undefined): FinishReason {
  if (!reason) return null;
  return FINISH_REASONS[reason] ?? null;
}

/** Yields the payload of each SSE `data:` line from an OpenAI-style stream. */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const boundary = /\r?\n\r?\n/;
  let buffer = "";

  const drain = function* (input: string): Generator<string> {
    for (const line of input.split(/\r?\n/)) {
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let match = boundary.exec(buffer);
      while (match) {
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        yield* drain(block);
        match = boundary.exec(buffer);
      }
    }
    buffer += decoder.decode();
    yield* drain(buffer);
  } finally {
    reader.releaseLock();
  }
}

async function requestChatCompletion(
  config: ProviderConfig,
  request: GenerationRequest,
  stream: boolean,
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: stream ? "text/event-stream" : "application/json",
    // ngrok's free static domains answer browser-like GETs with an interstitial.
    "ngrok-skip-browser-warning": "true",
  };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  let response: Response;
  try {
    response = await fetch(endpointFor(config.baseUrl, "/chat/completions"), {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: request.model ?? config.model,
        messages: request.messages,
        temperature: request.temperature ?? 0.7,
        max_tokens: request.maxTokens ?? 450,
        stream,
      }),
      signal: request.signal,
    });
  } catch (error) {
    if (request.signal?.aborted) throw error;
    throw new ProviderError(config.id, `Cannot reach ${config.label}`, {
      retryable: true,
      cause: error,
    });
  }

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new ProviderError(
      config.id,
      `${config.label} returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      { status: response.status, retryable: response.status === 429 || response.status >= 500 },
    );
  }

  return response;
}

export function createOpenAICompatibleAdapter(config: ProviderConfig): ProviderAdapter {
  return {
    config,

    async *stream(request: GenerationRequest): AsyncGenerator<StreamDelta> {
      const response = await requestChatCompletion(config, request, true);
      if (!response.body) {
        throw new ProviderError(config.id, `${config.label} returned an empty stream`);
      }

      let produced = false;
      for await (const payload of readSseData(response.body)) {
        if (!payload || payload === "[DONE]") continue;

        let parsed: RawCompletion;
        try {
          parsed = JSON.parse(payload) as RawCompletion;
        } catch {
          continue;
        }

        if (parsed.error?.message) {
          throw new ProviderError(config.id, `${config.label}: ${parsed.error.message}`);
        }

        const choice = parsed.choices?.[0];
        const text = extractContent(choice?.delta?.content);
        if (text) produced = true;

        const usage = normalizeUsage(parsed.usage);
        const finishReason = normalizeFinishReason(choice?.finish_reason);
        if (text || usage || finishReason) {
          yield { text, usage, finishReason };
        }
      }

      if (!produced) {
        throw new ProviderError(config.id, `${config.label} finished without producing text`);
      }
    },

    async complete(request: GenerationRequest): Promise<CompletionResult> {
      const response = await requestChatCompletion(config, request, false);
      let parsed: RawCompletion;
      try {
        parsed = (await response.json()) as RawCompletion;
      } catch (error) {
        throw new ProviderError(config.id, `${config.label} returned invalid JSON`, { cause: error });
      }

      const choice = parsed.choices?.[0];
      const text = extractContent(choice?.message?.content).trim();
      if (!text) {
        throw new ProviderError(config.id, `${config.label} returned an empty completion`);
      }

      return {
        text,
        usage: normalizeUsage(parsed.usage),
        finishReason: normalizeFinishReason(choice?.finish_reason),
      };
    },
  };
}
