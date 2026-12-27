/**
 * GET /api/v1/models — model catalogue for authenticated developers.
 */

import { NextResponse, type NextRequest } from "next/server";
import { authenticateApiKey } from "@/lib/devapi/keys";
import { getPlan } from "@/lib/devapi/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CREATED = 1_735_689_600; // 2025-01-01, stable across requests

const MODELS = [
  {
    id: "minch-1.0-pro",
    label: "Minch 1.0 Pro",
    context_window: 8192,
    description: "Best quality; QLoRA-tuned multilingual base with knowledge grounding.",
    tiers: ["builder_etb", "campus_etb"],
  },
  {
    id: "minch-1.0-flash",
    label: "Minch 1.0 Flash",
    context_window: 4096,
    description: "Lowest latency for chat and classification.",
    tiers: ["free_beta", "builder_etb", "campus_etb"],
  },
  {
    id: "minch-1.0-voice",
    label: "Minch 1.0 Voice",
    context_window: 4096,
    description: "Tuned for short spoken turns in Amharic, Afaan Oromoo and Tigrinya.",
    tiers: ["free_beta", "builder_etb", "campus_etb"],
  },
] as const;

export async function GET(request: NextRequest): Promise<Response> {
  const raw = /^Bearer\s+(.+)$/i.exec((request.headers.get("authorization") ?? "").trim())?.[1] ?? "";
  const record = raw ? await authenticateApiKey(raw) : null;
  if (!record) {
    return NextResponse.json(
      { error: { message: "Provide a valid API key.", type: "authentication_error", code: "invalid_api_key" } },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const plan = getPlan(record.plan);

  return NextResponse.json(
    {
      object: "list",
      data: MODELS.map((model) => ({
        id: model.id,
        object: "model",
        created: CREATED,
        owned_by: "minch-ai",
        permission: [],
        label: model.label,
        context_window: model.context_window,
        description: model.description,
        available_on_your_plan: (model.tiers as readonly string[]).includes(plan.id),
        languages: ["am", "om", "ti", "en"],
        requires_plan: model.tiers,
      })),
      plan: plan.id,
    },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
