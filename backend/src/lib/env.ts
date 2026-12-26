import { z } from "zod";

const optionalString = z.string().trim().default("");

const booleanFlag = z.preprocess(
  (value) => value === true || value === "true" || value === "1",
  z.boolean(),
);

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  MINCH_INFERENCE_URL: optionalString,
  MINCH_INFERENCE_API_KEY: optionalString,
  MINCH_INFERENCE_MODEL: z.string().trim().default("minch-ai/minch-1"),
  MINCH_MODEL_PRO: optionalString,
  MINCH_MODEL_FLASH: optionalString,
  MINCH_MODEL_VOICE: optionalString,

  FALLBACK_API_BASE_URL: optionalString,
  FALLBACK_API_KEY: optionalString,
  FALLBACK_MODEL: z.string().trim().default("gpt-4o-mini"),
  FALLBACK_EMBEDDING_MODEL: z.string().trim().default("text-embedding-3-small"),

  DATABASE_URL: optionalString,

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
