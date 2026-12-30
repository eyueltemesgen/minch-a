/**
 * GET /api/admin/feedback — the quality queue.
 *
 * Filters: `rating=up|down|all`, `approved=0|1|all`, `limit` (max 200).
 * Returns the prompt and the answer that was rated, so the reviewer never has to
 * reconstruct them from the conversation graph.
 */

import { requireAdminAccess } from "@/lib/admin-auth";
import { errorJson, json } from "@/lib/devapi/http";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson("UNAUTHORIZED", admin.message ?? "Forbidden", admin.status);
  if (!databaseConfigured) return json({ items: [], total: 0 });

  const url = new URL(request.url);
  const rating = url.searchParams.get("rating") ?? "all";
  const approved = url.searchParams.get("approved") ?? "all";
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));

  const where = {
    ...(rating === "up" || rating === "down"
      ? { rating: rating === "up" ? ("UP" as const) : ("DOWN" as const) }
      : {}),
    ...(approved === "1" ? { approved: true } : approved === "0" ? { approved: false } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.feedback.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        createdAt: true,
        rating: true,
        language: true,
        comment: true,
        promptText: true,
        responseText: true,
        model: true,
        provider: true,
        approved: true,
        reviewedAt: true,
        conversationId: true,
        sessionId: true,
      },
    }),
    prisma.feedback.count({ where }),
  ]);

  return json({ items, total });
}
