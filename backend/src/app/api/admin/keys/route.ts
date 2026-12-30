/** GET /api/admin/keys — every key with its owner, so abuse is visible at a glance. */

import { requireAdminAccess } from "@/lib/admin-auth";
import { errorJson, json } from "@/lib/devapi/http";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson("UNAUTHORIZED", admin.message ?? "Forbidden", admin.status);
  if (!databaseConfigured) return json({ keys: [] });

  const keys = await prisma.apiKey.findMany({
    orderBy: { createdAt: "desc" },
    take: 300,
    select: {
      id: true,
      label: true,
      prefix: true,
      last4: true,
      plan: true,
      createdAt: true,
      lastUsedAt: true,
      revokedAt: true,
      suspendedAt: true,
      requestsTotal: true,
      tokensTotal: true,
      dailyRequestLimit: true,
      monthlyTokenQuota: true,
      account: { select: { id: true, email: true, plan: true } },
    },
  });
  return json({ keys });
}
