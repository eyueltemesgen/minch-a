import { getEnv } from "@/lib/env";
import { endpointFor } from "./openai-compatible";
import { getEmbeddingTarget } from "./router";

interface EmbeddingResponse {
  data?: Array<{ embedding?: number[] }>;
}

export async function embedText(text: string): Promise<number[] | null> {
  const target = getEmbeddingTarget();
  if (!target || !text.trim()) return null;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;

  const response = await fetch(endpointFor(target.baseUrl, "/embeddings"), {
    method: "POST",
    headers,
    body: JSON.stringify({ model: target.model, input: text.slice(0, 8000) }),
    signal: AbortSignal.timeout(getEnv().GENERATION_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Embedding endpoint returned HTTP ${response.status}`);
  }

  const payload = (await response.json()) as EmbeddingResponse;
  const embedding = payload.data?.[0]?.embedding;
  return Array.isArray(embedding) && embedding.length > 0 ? embedding : null;
}
