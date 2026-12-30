import { z } from "zod";

const optionalString = z.string().trim().default("");

const booleanFlag = z.preprocess(
  (value) => value === true || value === "true" || value === "1",
  z.boolean(),
);

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  // The self-hosted brain. One OpenAI-compatible endpoint we run ourselves
  // (llama.cpp on a Hugging Face Space, a Kaggle GPU tunnel, vLLM, Ollama).
  // There is deliberately no third-party LLM variable in this schema.
  SELF_HOSTED_LLM_URL: optionalString,
  SELF_HOSTED_LLM_MODEL: z.string().trim().default("minch-ai-v1"),
  INFERENCE_API_KEY: optionalString,

  MINCH_INFERENCE_URL: optionalString,
  MINCH_INFERENCE_API_KEY: optionalString,
  MINCH_INFERENCE_MODEL: z.string().trim().default("minch-ai/minch-1"),
  MINCH_MODEL_PRO: optionalString,
  MINCH_MODEL_FLASH: optionalString,
  MINCH_MODEL_VOICE: optionalString,

  // Developer-API model routing: comma-separated endpoints are tried in order.
  LOCAL_MODEL_URL: optionalString,
  LOCAL_MODEL_NAME: z.string().trim().default("minch-ai/minch-1"),
  LOCAL_MODEL_API_KEY: optionalString,
  LOCAL_MODEL_FALLBACK_URL: optionalString,
  LOCAL_MODEL_ENDPOINTS: optionalString,

  MINCH_ADMIN_TOKEN: optionalString,
  ADMIN_SECRET: optionalString,
  MINCH_BETA_KEYS: optionalString,
  MINCH_PUBLIC_BASE_URL: optionalString,
  MINCH_BUILTIN_KNOWLEDGE_DIR: optionalString,

  R2_ACCOUNT_ID: optionalString,
  R2_ACCESS_KEY_ID: optionalString,
  R2_SECRET_ACCESS_KEY: optionalString,
  R2_BUCKET: optionalString,
  R2_PUBLIC_BASE_URL: optionalString,
  R2_ENDPOINT: optionalString,

  FALLBACK_API_BASE_URL: optionalString,
  FALLBACK_API_KEY: optionalString,
  FALLBACK_MODEL: z.string().trim().default("gpt-4o-mini"),
  FALLBACK_EMBEDDING_MODEL: z.string().trim().default("text-embedding-3-small"),

  DATABASE_URL: optionalString,

  // Offline only: with no provider configured, answer from the packs when a hit
  // is this strong. A configured model always writes the answer instead, with
  // the same hits as grounding.
  MINCH_KNOWLEDGE_FIRST: z.preprocess(
    (value) => (value === undefined || value === "" ? true : value === true || value === "true" || value === "1"),
    z.boolean(),
  ),
  // 2 = any title/keyword match; a fuzzy (typo) title match scores 2.25.
  MINCH_KNOWLEDGE_CONFIDENCE: z.coerce.number().min(0).max(10).default(2),

  // Characters of grounding text handed to the model. A CPU server spends the
  // whole Vercel budget pre-filling an unbounded prompt, and Ge'ez costs ~1.2
  // tokens per character, so the cap matters more here than on GPU nodes.
  MINCH_GROUNDING_MAX_CHARS: z.coerce.number().int().min(400).max(12_000).default(2000),

  MINCH_RAG_ENABLED: booleanFlag,
  MINCH_RAG_TOP_K: z.coerce.number().int().min(1).max(20).default(4),

  TELEGRAM_BOT_TOKEN: optionalString,
  TELEGRAM_WEBHOOK_SECRET: optionalString,
  TELEGRAM_ALLOWED_CHAT_IDS: optionalString,

  CHAT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(30),
  GENERATION_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(55_000),
  MINCH_ENABLE_MOCK_PROVIDER: booleanFlag,
});

export type MinchEnv = z.infer<typeof EnvSchema>;

let cached: MinchEnv | null = null;

/** Parse process.env once per server instance. Invalid numbers fall back to defaults. */
export function getEnv(): MinchEnv {
  if (!cached) {
    cached = EnvSchema.parse(process.env);
  }
  return cached;
}

/** Only used by tests. */
export function resetEnvCache(): void {
  cached = null;
}
