import { getEnv, type MinchEnv } from "@/lib/env";
import { createMockAdapter } from "./mock";
import { createOpenAICompatibleAdapter } from "./openai-compatible";
import {
  ProviderError,
  type CompletionResult,
  type GenerationRequest,
  type ModelHint,
  type ProviderAdapter,
  type ProviderConfig,
  type StreamDelta,
} from "./types";

export interface Attempt {
  provider: string;
  message: string;
}

export class ProviderChainError extends Error {
  readonly attempts: Attempt[];

  constructor(attempts: Attempt[]) {
    const detail =
      attempts.length === 0
        ? "no inference provider is configured"
        : attempts.map((attempt) => `${attempt.provider}: ${attempt.message}`).join(" | ");
    super(`All inference providers failed (${detail})`);
    this.name = "ProviderChainError";
    this.attempts = attempts;
  }

  get unconfigured(): boolean {
    return this.attempts.length === 0;
  }
}

const MODEL_OVERRIDE_ENV: Record<ModelHint, keyof MinchEnv> = {
  "minch-1.0-pro": "MINCH_MODEL_PRO",
  "minch-1.0-flash": "MINCH_MODEL_FLASH",
  "minch-1.0-voice": "MINCH_MODEL_VOICE",
};

export function buildProviderConfigs(): ProviderConfig[] {
  const env = getEnv();
  const configs: ProviderConfig[] = [];
  const seen = new Set<string>();

  const pushLocal = (id: string, baseUrl: string, label: string) => {
    const trimmed = baseUrl.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    configs.push({
      id,
      kind: "primary",
      label,
      baseUrl: trimmed,
      apiKey: env.LOCAL_MODEL_API_KEY || undefined,
      model: env.LOCAL_MODEL_NAME,
    });
  };

  // SELF_HOSTED_LLM_URL is the documented hook: paste the llama.cpp Space or a
  // Kaggle cloudflared tunnel here and it takes over from every other node.
  const selfHosted = env.SELF_HOSTED_LLM_URL.trim();
  if (selfHosted && !seen.has(selfHosted)) {
    seen.add(selfHosted);
    configs.push({
      id: "self-hosted",
      kind: "primary",
      label: "Minch 1.0 (self-hosted llama.cpp)",
      baseUrl: selfHosted,
      apiKey: env.INFERENCE_API_KEY || env.LOCAL_MODEL_API_KEY || undefined,
      model: env.SELF_HOSTED_LLM_MODEL,
    });
  }

  // Developer API routing: LOCAL_MODEL_ENDPOINTS wins, then the single URL and
  // its fallback, so a GPU node restart only costs one failover hop.
  env.LOCAL_MODEL_ENDPOINTS.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .forEach((endpoint, index) => pushLocal(`local-${index + 1}`, endpoint, `Minch 1.0 node ${index + 1}`));
  if (env.LOCAL_MODEL_URL) pushLocal("local", env.LOCAL_MODEL_URL, "Minch 1.0 (vLLM/Ollama)");
  if (env.LOCAL_MODEL_FALLBACK_URL) {
    pushLocal("local-fallback", env.LOCAL_MODEL_FALLBACK_URL, "Minch 1.0 (fallback node)");
  }

  if (env.MINCH_INFERENCE_URL && !seen.has(env.MINCH_INFERENCE_URL)) {
    configs.push({
      id: "primary",
      kind: "primary",
      label: "Minch 1.0 (self-hosted vLLM/Ollama)",
      baseUrl: env.MINCH_INFERENCE_URL,
      apiKey: env.MINCH_INFERENCE_API_KEY || undefined,
      model: env.MINCH_INFERENCE_MODEL,
    });
  }

  if (env.FALLBACK_API_BASE_URL) {
    configs.push({
      id: "fallback",
      kind: "fallback",
      label: "Bootstrap fallback (hosted OpenAI-compatible API)",
      baseUrl: env.FALLBACK_API_BASE_URL,
      apiKey: env.FALLBACK_API_KEY || undefined,
      model: env.FALLBACK_MODEL,
    });
  }

  if (env.MINCH_ENABLE_MOCK_PROVIDER) {
    configs.push({
      id: "mock",
      kind: "mock",
      label: "Local mock provider (development only)",
      baseUrl: "mock://local",
      model: "minch-1.0-pro",
    });
  }

  return configs;
}

function resolveModel(config: ProviderConfig, hint: ModelHint | undefined): string {
  if (hint) {
    const override = getEnv()[MODEL_OVERRIDE_ENV[hint]];
    if (typeof override === "string" && override.length > 0) return override;
  }
  if (config.kind === "mock") return hint ?? config.model;
  return config.model;
}

function createAdapter(config: ProviderConfig): ProviderAdapter {
  return config.kind === "mock"
    ? createMockAdapter(config)
    : createOpenAICompatibleAdapter(config);
}

export interface RouterStreamChunk {
  provider: ProviderConfig;
  model: string;
  delta: StreamDelta;
}

/**
 * Streams from the provider chain. A provider is only skipped while it has not
 * produced any text: once output is flowing a failure is surfaced instead of
 * restarting the answer on the next provider (which would duplicate tokens).
 */
export async function* streamChat(
  request: GenerationRequest,
  modelHint?: ModelHint,
): AsyncGenerator<RouterStreamChunk, void, unknown> {
  const configs = buildProviderConfigs();
  const attempts: Attempt[] = [];

  for (const config of configs) {
    const adapter = createAdapter(config);
    const model = resolveModel(config, modelHint);
    let emitted = false;

    try {
      for await (const delta of adapter.stream({
        ...request,
        model,
      })) {
        if (delta.text) emitted = true;
        yield { provider: config, model, delta };
      }
      return;
    } catch (error) {
      if (request.signal?.aborted) throw error;

      attempts.push({
        provider: config.id,
        message: error instanceof Error ? error.message : String(error),
      });

      if (emitted) {
        // Partial answer already sent to the client; do not fall back.
        throw new ProviderChainError(attempts);
      }

      if (error instanceof ProviderError && !error.retryable) {
        // Authentication/quota errors will fail on the fallback too, but trying
        // costs little, so the chain continues. The attempt is recorded above.
      }
    }
  }

  throw new ProviderChainError(attempts);
}

export interface RouterCompletion extends CompletionResult {
  provider: ProviderConfig;
  model: string;
}

export async function completeChat(
  request: GenerationRequest,
  modelHint?: ModelHint,
): Promise<RouterCompletion> {
  const configs = buildProviderConfigs();
  const attempts: Attempt[] = [];
  const signal =
    request.signal ?? AbortSignal.timeout(getEnv().GENERATION_TIMEOUT_MS);

  for (const config of configs) {
    const adapter = createAdapter(config);
    const model = resolveModel(config, modelHint);
    try {
      const result = await adapter.complete({ ...request, model, signal });
      return { ...result, provider: config, model };
    } catch (error) {
      attempts.push({
        provider: config.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  throw new ProviderChainError(attempts);
}

export interface ProviderSummary {
  id: string;
  kind: ProviderConfig["kind"];
  label: string;
  model: string;
  host: string;
}

export function describeProviders(): ProviderSummary[] {
  return buildProviderConfigs().map((config) => {
    let host = config.baseUrl;
    try {
      host = new URL(config.baseUrl).host;
    } catch {
      // mock:// URLs have no host; keep the raw value.
    }
    return {
      id: config.id,
      kind: config.kind,
      label: config.label,
      model: config.model,
      host,
    };
  });
}

export function hasInferenceProvider(): boolean {
  return buildProviderConfigs().length > 0;
}

export interface EmbeddingTarget {
  baseUrl: string;
  apiKey?: string;
  model: string;
  providerId: string;
}

/**
 * Embeddings use the hosted fallback API when available (self-hosted chat
 * servers rarely expose an embedding model), otherwise the primary endpoint.
 */
export function getEmbeddingTarget(): EmbeddingTarget | null {
  const env = getEnv();
  if (env.FALLBACK_API_BASE_URL) {
    return {
      baseUrl: env.FALLBACK_API_BASE_URL,
      apiKey: env.FALLBACK_API_KEY || undefined,
      model: env.FALLBACK_EMBEDDING_MODEL,
      providerId: "fallback",
    };
  }
  if (env.MINCH_INFERENCE_URL) {
    return {
      baseUrl: env.MINCH_INFERENCE_URL,
      apiKey: env.MINCH_INFERENCE_API_KEY || undefined,
      model: env.FALLBACK_EMBEDDING_MODEL,
      providerId: "primary",
    };
  }
  return null;
}
