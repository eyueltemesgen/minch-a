/**
 * PATCH /api/admin/keys/:id — suspend, resume, re-plan or re-limit one key.
 * DELETE revokes it permanently (the row stays for usage history).
 */

import { z } from "zod";
import { requireAdminAccess } from "@/lib/admin-auth";
import { errorJson, json, readJson } from "@/lib/devapi/http";
import { PLAN_IDS } from "@/lib/devapi/plans";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  suspended: z.boolean().optional(),
  plan: z.enum(PLAN_IDS).optional(),
  dailyRequestLimit: z.number().int().min(0).max(1_000_000).nullable().optional(),
  monthlyTokenQuota: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
});

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: Context): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson("UNAUTHORIZED", admin.message ?? "Forbidden", admin.status);
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Keys need DATABASE_URL.", 503);

  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return errorJson("INVALID_REQUEST", "Invalid key update.");

  const { id } = await context.params;
  const { suspended, ...rest } = parsed.data;
  const key = await prisma.apiKey
    .update({
      where: { id },
      data: { ...rest, ...(suspended === undefined ? {} : { suspendedAt: suspended ? new Date() : null }) },
      select: { id: true, label: true, suspendedAt: true, plan: true, dailyRequestLimit: true, monthlyTokenQuota: true },
    })
    .catch(() => null);
  if (!key) return errorJson("NOT_FOUND", "Key not found.", 404);
  return json({ key });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson("UNAUTHORIZED", admin.message ?? "Forbidden", admin.status);
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Keys need DATABASE_URL.", 503);

  const { id } = await context.params;
  const key = await prisma.apiKey
    .update({ where: { id }, data: { revokedAt: new Date() }, select: { id: true } })
    .catch(() => null);
  if (!key) return errorJson("NOT_FOUND", "Key not found.", 404);
  return json({ ok: true, id });
}
