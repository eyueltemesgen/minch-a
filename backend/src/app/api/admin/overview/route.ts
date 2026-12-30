/**
 * GET /api/admin/overview — the numbers behind /admin.
 *
 * Health is measured, not guessed: database latency is a real round-trip, the
 * inference server is probed live, and the R2 pointer is read from the bucket.
 * Analytics come from usage_logs, so they survive a Vercel cold start.
 */

import { requireAdminAccess } from "@/lib/admin-auth";
import { errorJson, json } from "@/lib/devapi/http";
import { knowledgeLoadSource, loadLocalKnowledge } from "@/lib/devapi/local-knowledge";
import { getEnv } from "@/lib/env";
import { databaseConfigured, prisma } from "@/lib/prisma";
import { describeProviders, hasInferenceProvider } from "@/lib/providers/router";
import { getR2Object } from "@/lib/r2-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ModelPointer {
  key?: string;
  model?: string;
  note?: string;
  updatedAt?: string;
  size?: number;
}

async function databaseLatency(): Promise<{ reachable: boolean; latencyMs: number | null }> {
  if (!databaseConfigured) return { reachable: false, latencyMs: null };
  const started = Date.now();
  try {
    await prisma.$queryRawUnsafe("select 1");
    return { reachable: true, latencyMs: Date.now() - started };
  } catch {
    return { reachable: false, latencyMs: null };
  }
}

async function inferenceProbe(): Promise<{
  configured: boolean;
  url: string | null;
  model: string | null;
  reachable: boolean;
  latencyMs: number | null;
  status: number | null;
}> {
  const env = getEnv();
  const base = env.SELF_HOSTED_LLM_URL?.replace(/\/+$/, "") ?? "";
  if (!base) {
    return { configured: false, url: null, model: null, reachable: false, latencyMs: null, status: null };
  }
  const started = Date.now();
  try {
    const response = await fetch(`${base}/models`, {
      signal: AbortSignal.timeout(5000),
      headers: { "ngrok-skip-browser-warning": "1" },
    });
    return {
      configured: true,
      url: base,
      model: env.SELF_HOSTED_LLM_MODEL ?? null,
      reachable: response.ok,
      latencyMs: Date.now() - started,
      status: response.status,
    };
  } catch {
    return {
      configured: true,
      url: base,
      model: env.SELF_HOSTED_LLM_MODEL ?? null,
      reachable: false,
      latencyMs: Date.now() - started,
      status: null,
    };
  }
}

async function modelPointer(): Promise<ModelPointer | null> {
  try {
    const object = await getR2Object("models/latest.json");
    if (!object) return null;
    const text = Buffer.from(object.body).toString("utf8");
    return JSON.parse(text) as ModelPointer;
  } catch {
    return null;
  }
}

export async function GET(request: Request): Promise<Response> {
  const admin = await requireAdminAccess(request.headers);
  if (!admin.ok) return errorJson(admin.status === 401 ? "UNAUTHORIZED" : "ADMIN_DISABLED", admin.message ?? "Forbidden", admin.status);

  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const [db, inference, pointer, knowledge] = await Promise.all([
    databaseLatency(),
    inferenceProbe(),
    modelPointer(),
    loadLocalKnowledge().then((entries) => ({ entries: entries.length, source: knowledgeLoadSource() })),
  ]);

  let analytics = {
    requests24h: 0,
    requests7d: 0,
    tokens24h: 0,
    tokens7d: 0,
    errors7d: 0,
    errorRate: 0,
    activeAccounts7d: 0,
    activeKeys24h: 0,
    totalAccounts: 0,
    totalKeys: 0,
    signups7d: 0,
    languages: [] as { language: string; count: number }[],
    topKeys: [] as {
      id: string;
      label: string | null;
      prefix: string;
      accountEmail: string | null;
      requests: number;
      tokens: number;
    }[],
    feedback: { pending: 0, approved: 0, up: 0, down: 0 },
  };

  if (db.reachable) {
    const [day, week, errors7d, distinctAccounts, distinctKeys, accounts, keys, signups, languages, topKeys, pending, approved, up, down] =
      await Promise.all([
        prisma.usageLog.aggregate({
          where: { createdAt: { gte: dayAgo } },
          _count: { _all: true },
          _sum: { totalTokens: true },
        }),
        prisma.usageLog.aggregate({
          where: { createdAt: { gte: weekAgo } },
          _count: { _all: true },
          _sum: { totalTokens: true },
        }),
        prisma.usageLog.count({ where: { createdAt: { gte: weekAgo }, status: { gte: 400 } } }),
        prisma.usageLog.findMany({
          where: { createdAt: { gte: weekAgo }, accountId: { not: null } },
          distinct: ["accountId"],
          select: { accountId: true },
        }),
        prisma.usageLog.findMany({
          where: { createdAt: { gte: dayAgo }, apiKeyId: { not: null } },
          distinct: ["apiKeyId"],
          select: { apiKeyId: true },
        }),
        prisma.developerAccount.count(),
        prisma.apiKey.count({ where: { revokedAt: null } }),
        prisma.developerAccount.count({ where: { createdAt: { gte: weekAgo } } }),
        prisma.usageLog.groupBy({
          by: ["language"],
          where: { createdAt: { gte: weekAgo } },
          _count: { _all: true },
          orderBy: { _count: { language: "desc" } },
        }),
        prisma.usageLog.groupBy({
          by: ["apiKeyId"],
          where: { createdAt: { gte: weekAgo }, apiKeyId: { not: null } },
          _count: { _all: true },
          _sum: { totalTokens: true },
          orderBy: { _count: { apiKeyId: "desc" } },
          take: 5,
        }),
        prisma.feedback.count({ where: { approved: false } }),
        prisma.feedback.count({ where: { approved: true } }),
        prisma.feedback.count({ where: { rating: "UP" } }),
        prisma.feedback.count({ where: { rating: "DOWN" } }),
      ]);

    const topKeyRows = await prisma.apiKey.findMany({
      where: { id: { in: topKeys.map((row) => row.apiKeyId).filter((id): id is string => Boolean(id)) } },
      select: { id: true, label: true, prefix: true, account: { select: { email: true } } },
    });
    const keyInfo = new Map(topKeyRows.map((row) => [row.id, row]));
    const requests7d = week._count._all;

    analytics = {
      requests24h: day._count._all,
      requests7d,
      tokens24h: day._sum.totalTokens ?? 0,
      tokens7d: week._sum.totalTokens ?? 0,
      errors7d,
      errorRate: requests7d === 0 ? 0 : Number(((errors7d / requests7d) * 100).toFixed(2)),
      activeAccounts7d: distinctAccounts.length,
      activeKeys24h: distinctKeys.length,
      totalAccounts: accounts,
      totalKeys: keys,
      signups7d: signups,
      languages: languages.map((row) => ({ language: row.language, count: row._count._all })),
      topKeys: topKeys.map((row) => ({
        id: row.apiKeyId ?? "",
        label: keyInfo.get(row.apiKeyId ?? "")?.label ?? null,
        prefix: keyInfo.get(row.apiKeyId ?? "")?.prefix ?? "",
        accountEmail: keyInfo.get(row.apiKeyId ?? "")?.account?.email ?? null,
        requests: row._count._all,
        tokens: row._sum.totalTokens ?? 0,
      })),
      feedback: { pending, approved, up, down },
    };
  }

  return json({
    system: {
      time: new Date().toISOString(),
      database: { configured: databaseConfigured, ...db },
      inference: { ...inference, providers: describeProviders(), anyConfigured: hasInferenceProvider() },
      modelPointer: pointer,
      knowledge,
      mockProvider: getEnv().MINCH_ENABLE_MOCK_PROVIDER,
    },
    analytics,
    admin: { via: admin.via, email: admin.account?.email ?? null },
  });
}
