/**
 * PATCH /api/admin/accounts/:id — tier, credits, quota, suspension, role.
 *
 * Credits are ETB integers; a negative balance is rejected because "top up"
 * is the only way the number should ever grow.
 */

import { z } from "zod";
import { requireAdminAccess } from "@/lib/admin-auth";
import { errorJson, json, readJson } from "@/lib/devapi/http";
import { PLAN_IDS } from "@/lib/devapi/plans";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  plan: z.enum(PLAN_IDS).optional(),
  creditsEtb: z.number().int().min(0).max(10_000_000).optional(),
  monthlyTokenQuota: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  suspended: z.boolean().optional(),
  role: z.enum(["user", "admin"]).optional(),
});

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: Context): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson("UNAUTHORIZED", admin.message ?? "Forbidden", admin.status);
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Accounts need DATABASE_URL.", 503);

  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) {
    return errorJson("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid account update.");
  }

  const { id } = await context.params;
  const { suspended, ...rest } = parsed.data;
  const account = await prisma.developerAccount
    .update({
      where: { id },
      data: { ...rest, ...(suspended === undefined ? {} : { suspendedAt: suspended ? new Date() : null }) },
      select: {
        id: true,
        email: true,
        plan: true,
        role: true,
        creditsEtb: true,
        monthlyTokenQuota: true,
        suspendedAt: true,
      },
    })
    .catch(() => null);
  if (!account) return errorJson("NOT_FOUND", "Account not found.", 404);
  return json({ account });
}
