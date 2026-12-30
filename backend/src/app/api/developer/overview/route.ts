/**
 * GET /api/developer/overview — everything the portal renders for one account:
 * tier, credit balance, month-to-date usage, per-key counters and a 14-day
 * request/token series.
 */

import { getPlan, planList } from "@/lib/devapi/plans";
import { accountTotals, startOfMonth } from "@/lib/devapi/usage-log";
import { json, requireAccount } from "@/lib/devapi/http";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const { account, response } = await requireAccount(request.headers);
  if (!account) return response;

  const plan = getPlan(account.plan);
  if (!databaseConfigured) {
    return json({ account, plan, plans: planList(), usage: null, keys: [], series: [] });
  }

  const since = startOfMonth();
  const fourteenDaysAgo = new Date(Date.now() - 13 * 24 * 60 * 60 * 1000);
  const [usage, keys, daily] = await Promise.all([
    accountTotals(account.id, since),
    prisma.apiKey.findMany({
      where: { accountId: account.id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        label: true,
        prefix: true,
        last4: true,
        createdAt: true,
        lastUsedAt: true,
        revokedAt: true,
        suspendedAt: true,
        requestsTotal: true,
        tokensTotal: true,
        dailyRequestLimit: true,
        monthlyTokenQuota: true,
      },
    }),
    prisma.dailyUsage.groupBy({
      by: ["day"],
      where: { apiKey: { accountId: account.id }, day: { gte: fourteenDaysAgo } },
      _sum: { requests: true, tokens: true },
      orderBy: { day: "asc" },
    }),
  ]);

  const today = new Date().toISOString().slice(0, 10);
  const todayRows = await prisma.dailyUsage.groupBy({
    by: ["apiKeyId"],
    where: { apiKey: { accountId: account.id }, day: new Date(today) },
    _sum: { requests: true, tokens: true },
  });
  const byKey = new Map(todayRows.map((row) => [row.apiKeyId, row._sum]));

  return json({
    account,
    plan,
    plans: planList(),
    usage: { ...usage, since: usage.since.toISOString() },
    keys: keys.map((key) => ({
      ...key,
      requestsToday: byKey.get(key.id)?.requests ?? 0,
      tokensToday: byKey.get(key.id)?.tokens ?? 0,
      dailyLimit: key.dailyRequestLimit ?? plan.dailyRequests,
      monthlyLimit: key.monthlyTokenQuota ?? account.monthlyTokenQuota ?? null,
    })),
    series: daily.map((row) => ({
      day: row.day.toISOString().slice(0, 10),
      requests: row._sum.requests ?? 0,
      tokens: row._sum.tokens ?? 0,
    })),
  });
}
