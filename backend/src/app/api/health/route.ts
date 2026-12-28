import { NextResponse } from "next/server";
import { databasePing } from "@/lib/conversation-store";
import { getEnv } from "@/lib/env";
import { databaseConfigured } from "@/lib/prisma";
import { knowledgeLoadSource, loadLocalKnowledge } from "@/lib/devapi/local-knowledge";
import { describeProviders, hasInferenceProvider } from "@/lib/providers/router";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const env = getEnv();
  const databaseReachable = await databasePing();
  const knowledgeEntries = (await loadLocalKnowledge()).length;

  return NextResponse.json(
    {
      ok: true,
      service: "minch-ai-backend",
      version: "0.1.0",
      inferenceConfigured: hasInferenceProvider(),
      providers: describeProviders(),
      database: {
        configured: databaseConfigured,
        reachable: databaseReachable,
      },
      rag: { enabled: env.MINCH_RAG_ENABLED },
      selfHostedLlm: {
        configured: Boolean(env.SELF_HOSTED_LLM_URL),
        model: env.SELF_HOSTED_LLM_URL ? env.SELF_HOSTED_LLM_MODEL : null,
      },
      knowledge: {
        first: env.MINCH_KNOWLEDGE_FIRST,
        confidence: env.MINCH_KNOWLEDGE_CONFIDENCE,
        entries: knowledgeEntries,
        source: knowledgeLoadSource(),
      },
      telegram: { configured: Boolean(env.TELEGRAM_BOT_TOKEN) },
      mockProvider: env.MINCH_ENABLE_MOCK_PROVIDER,
      time: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
