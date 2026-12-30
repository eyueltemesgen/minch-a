/**
 * Per-request accounting: one row per API call, plus the aggregates the portal
 * and the admin dashboard read. Writes are best-effort — a logging failure must
 * never turn a good answer into a 500.
 */

import { databaseConfigured, prisma } from "@/lib/prisma";

export interface RequestLogInput {
  apiKeyId?: string | null;
  accountId?: string | null;
  model: string;
  provider: string;
  language?: string;
  promptTokens?: number;
  completionTokens?: number;
  latencyMs?: number;
  status?: number;
  knowledgeHit?: boolean;
  streamed?: boolean;
  errorCode?: string | null;
}

export function startOfMonth(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function recordRequestLog(input: RequestLogInput): Promise<void> {
  if (!databaseConfigured) return;
  const promptTokens = Math.max(0, Math.round(input.promptTokens ?? 0));
  const completionTokens = Math.max(0, Math.round(input.completionTokens ?? 0));
  try {
    await prisma.usageLog.create({
      data: {
        apiKeyId: input.apiKeyId ?? null,
        accountId: input.accountId ?? null,
        model: input.model.slice(0, 120),
        provider: input.provider.slice(0, 40),
        language: (input.language ?? "auto").slice(0, 8),
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        latencyMs: Math.max(0, Math.round(input.latencyMs ?? 0)),
        status: input.status ?? 200,
        knowledgeHit: Boolean(input.knowledgeHit),
        streamed: Boolean(input.streamed),
        errorCode: input.errorCode?.slice(0, 64) ?? null,
      },
    });
  } catch (error) {
    console.error("[minch] usage log write failed:", error);
  }
}

/** Tokens this key has spent since the first of the month (UTC). */
export async function monthlyTokensForKey(apiKeyId: string): Promise<number> {
  if (!databaseConfigured) return 0;
  try {
    const result = await prisma.usageLog.aggregate({
      where: { apiKeyId, createdAt: { gte: startOfMonth() } },
      _sum: { totalTokens: true },
    });
    return result._sum.totalTokens ?? 0;
  } catch {
    return 0;
  }
}

export interface AccountTotals {
  requests: number;
  tokens: number;
  errors: number;
  languages: Record<string, number>;
  since: Date;
}

/** Month-to-date totals for one account, used by the portal and admin views. */
export async function accountTotals(accountId: string, since = startOfMonth()): Promise<AccountTotals> {
  if (!databaseConfigured) {
    return { requests: 0, tokens: 0, errors: 0, languages: {}, since };
  }
  const [totals, errors, languages] = await Promise.all([
    prisma.usageLog.aggregate({
      where: { accountId, createdAt: { gte: since } },
      _count: { _all: true },
      _sum: { totalTokens: true },
    }),
    prisma.usageLog.count({ where: { accountId, createdAt: { gte: since }, status: { gte: 400 } } }),
    prisma.usageLog.groupBy({
      by: ["language"],
      where: { accountId, createdAt: { gte: since } },
      _count: { _all: true },
    }),
  ]);
  return {
    requests: totals._count._all,
    tokens: totals._sum.totalTokens ?? 0,
    errors,
    languages: Object.fromEntries(languages.map((row) => [row.language, row._count._all])),
    since,
  };
}
