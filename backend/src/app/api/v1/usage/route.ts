/**
 * GET /api/v1/usage — today's quota consumption for the calling key.
 */

import { NextResponse, type NextRequest } from "next/server";
import { authenticateApiKey, usageSummary } from "@/lib/devapi/keys";
import { getPlan } from "@/lib/devapi/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  const raw = /^Bearer\s+(.+)$/i.exec((request.headers.get("authorization") ?? "").trim())?.[1] ?? "";
  const record = raw ? await authenticateApiKey(raw) : null;
  if (!record) {
    return NextResponse.json(
      { error: { message: "Provide a valid API key.", type: "authentication_error", code: "invalid_api_key" } },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const [summary, plan] = [await usageSummary(record), getPlan(record.plan)];

  return NextResponse.json(
    {
      object: "usage",
      key: { prefix: summary.keyPrefix, label: summary.label, source: record.source },
      plan: {
        id: plan.id,
        name: plan.name,
        price_etb: plan.priceEtb,
        period: plan.period,
        rpm_limit: plan.rpmLimit,
        max_tokens_per_request: plan.maxTokensPerRequest,
      },
      today: {
        requests: summary.used,
        limit: summary.limit,
        remaining: summary.remaining,
        tokens: summary.tokens,
        knowledge_hits: summary.knowledgeHits,
        compute_calls: summary.computeCalls,
        resets_at: summary.resetsAt,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
