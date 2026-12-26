import type {
  CompletionResult,
  GenerationRequest,
  ProviderAdapter,
  ProviderConfig,
  StreamDelta,
} from "./types";

/**
 * Development-only provider that lets the UI and API be exercised without a GPU
 * or an API key. Enable with MINCH_ENABLE_MOCK_PROVIDER=true. It is always last
 * in the chain and clearly labels its output.
 */
export function createMockAdapter(config: ProviderConfig): ProviderAdapter {
  const buildReply = (request: GenerationRequest): string => {
    const lastUser = [...request.messages].reverse().find((message) => message.role === "user");
    const question = lastUser?.content.slice(0, 240) ?? "";
    return [
      "ሰላም! This is the local Minch AI mock provider (ምንጭ AI).",
      "",
      "No inference endpoint is configured, so this canned reply only proves the streaming, persistence and feedback paths work.",
      question ? `You asked: “${question}”` : "",
      "",
      "Set MINCH_INFERENCE_URL (vLLM/Ollama) or FALLBACK_API_BASE_URL + FALLBACK_API_KEY to talk to a real model.",
    ]
      .filter(Boolean)
      .join("\n");
  };

  return {
    config,

    async *stream(request: GenerationRequest): AsyncGenerator<StreamDelta> {
      const reply = buildReply(request);
      const words = reply.split(/(\s+)/);
      for (const word of words) {
        if (request.signal?.aborted) return;
        if (word) yield { text: word };
      }
      yield { text: "", finishReason: "stop" };
    },

    async complete(request: GenerationRequest): Promise<CompletionResult> {
      return { text: buildReply(request), finishReason: "stop" };
    },
  };
}
