/**
 * GET /api/admin/feedback/export — download approved pairs as JSONL.
 *
 * The shape matches `data/qlora-dataset.jsonl`, so the file can be appended to
 * the next fine-tuning run without a conversion step. Down-voted pairs are
 * included only when `include=down` is passed, because a bad answer is useful
 * as a rejected sample, never as a target.
 */

import { requireAdminAccess } from "@/lib/admin-auth";
import { errorJson } from "@/lib/devapi/http";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LANG_CODE: Record<string, string> = { AM: "am", OM: "om", TI: "ti", EN: "en", AUTO: "auto" };

export async function GET(request: Request): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson("UNAUTHORIZED", admin.message ?? "Forbidden", admin.status);
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Feedback needs DATABASE_URL.", 503);

  const url = new URL(request.url);
  const includeDown = url.searchParams.get("include") === "down";

  const rows = await prisma.feedback.findMany({
    where: {
      approved: true,
      promptText: { not: null },
      responseText: { not: null },
      ...(includeDown ? {} : { rating: "UP" }),
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      rating: true,
      language: true,
      promptText: true,
      responseText: true,
      model: true,
      provider: true,
      createdAt: true,
    },
  });

  const lines = rows.map((row) =>
    JSON.stringify({
      messages: [
        { role: "user", content: row.promptText },
        { role: "assistant", content: row.responseText },
      ],
      language: LANG_CODE[row.language] ?? "auto",
      source: "feedback",
      rating: row.rating === "UP" ? "up" : "down",
      model: row.model,
      provider: row.provider,
      feedbackId: row.id,
      createdAt: row.createdAt.toISOString(),
    }),
  );

  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(lines.join("\n") + (lines.length ? "\n" : ""), {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Content-Disposition": `attachment; filename="minch-feedback-${stamp}.jsonl"`,
      "Cache-Control": "no-store",
    },
  });
}
