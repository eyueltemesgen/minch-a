export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export type FinishReason = "stop" | "length" | "content_filter" | "tool_calls" | null;

export type ProviderKind = "primary" | "fallback" | "mock";

export const MODEL_HINTS = ["minch-1.0-pro", "minch-1.0-flash", "minch-1.0-voice"] as const;
export type ModelHint = (typeof MODEL_HINTS)[number];

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
}

export interface GenerationRequest {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface StreamDelta {
  text: string;
  usage?: TokenUsage;
  finishReason?: FinishReason;
}

export interface CompletionResult {
  text: string;
  usage?: TokenUsage;
  finishReason: FinishReason;
}

export interface ProviderAdapter {
  readonly config: ProviderConfig;
  stream(request: GenerationRequest): AsyncGenerator<StreamDelta, void, unknown>;
  complete(request: GenerationRequest): Promise<CompletionResult>;
}

export class ProviderError extends Error {
  readonly providerId: string;
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(
    providerId: string,
    message: string,
    options: { status?: number; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ProviderError";
    this.providerId = providerId;
    this.status = options.status;
    this.retryable = options.retryable ?? true;
  }
}
