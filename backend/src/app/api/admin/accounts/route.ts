/** GET /api/admin/accounts — every developer account with its key count. */

import { requireAdminAccess } from "@/lib/admin-auth";
import { errorJson, json } from "@/lib/devapi/http";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson("UNAUTHORIZED", admin.message ?? "Forbidden", admin.status);
  if (!databaseConfigured) return json({ accounts: [] });

  const accounts = await prisma.developerAccount.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      plan: true,
      creditsEtb: true,
      monthlyTokenQuota: true,
      suspendedAt: true,
      createdAt: true,
      lastLoginAt: true,
      _count: { select: { keys: true } },
    },
  });
  return json({ accounts });
}
