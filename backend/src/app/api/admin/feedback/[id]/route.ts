/** PATCH /api/admin/feedback/:id — approve or unapprove a training pair. */

import { z } from "zod";
import { requireAdminAccess } from "@/lib/admin-auth";
import { errorJson, json, readJson } from "@/lib/devapi/http";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ approved: z.boolean() });

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: Context): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson("UNAUTHORIZED", admin.message ?? "Forbidden", admin.status);
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Feedback needs DATABASE_URL.", 503);

  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return errorJson("INVALID_REQUEST", "Send { approved: true | false }.");

  const { id } = await context.params;
  const item = await prisma.feedback
    .update({
      where: { id },
      data: { approved: parsed.data.approved, reviewedAt: new Date() },
      select: { id: true, approved: true, reviewedAt: true },
    })
    .catch(() => null);
  if (!item) return errorJson("NOT_FOUND", "Feedback not found.", 404);
  return json({ item });
}
