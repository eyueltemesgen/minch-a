/**
 * API key authentication and daily quota accounting.
 *
 * Keys are stored as SHA-256 hashes: the plaintext key exists only in the
 * response that creates it. Static beta keys (MINCH_BETA_KEYS) keep working
 * without a database, with counters held per process instance.
 */

import { createHash, randomBytes } from "node:crypto";
import { secureEquals } from "@/lib/admin-auth";
import { databaseConfigured, prisma } from "@/lib/prisma";
import { monthlyTokensForKey } from "./usage-log";
import { getPlan, type PlanId } from "./plans";

export const KEY_PREFIX = "minch_live_";

export interface ApiKeyRecord {
  id: string;
  plan: PlanId;
  accountId: string | null;
  label: string;
  prefix: string;
  source: "database" | "static";
  /** Per-key overrides set by an admin; null falls back to the plan. */
  dailyRequestLimit?: number | null;
  monthlyTokenQuota?: number | null;
}

export interface QuotaDecision {
  allowed: boolean;
  plan: PlanId;
  used: number;
  limit: number;
  remaining: number;
  resetsAt: string;
  reason?: string;
}

export function hashApiKey(raw: string): string {
  return createHash("sha256").update(raw.trim(), "utf8").digest("hex");
}

export function keyPrefix(raw: string): string {
  return raw.trim().slice(0, KEY_PREFIX.length + 6);
}

export function generateApiKey(): { raw: string; prefix: string; keyHash: string } {
  const raw = `${KEY_PREFIX}${randomBytes(24).toString("hex")}`;
  return { raw, prefix: keyPrefix(raw), keyHash: hashApiKey(raw) };
}

export function staticBetaKeys(): string[] {
  return (process.env.MINCH_BETA_KEYS ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
}

function staticRecord(raw: string): ApiKeyRecord {
  return {
    id: `static-${hashApiKey(raw).slice(0, 12)}`,
    plan: "free_beta",
    accountId: null,
    label: "Static beta key",
    prefix: keyPrefix(raw),
    source: "static",
  };
}

export async function authenticateApiKey(raw: string): Promise<ApiKeyRecord | null> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  for (const candidate of staticBetaKeys()) {
    if (secureEquals(trimmed, candidate)) {
      return staticRecord(trimmed);
    }
  }

  if (!databaseConfigured) {
    return null;
  }

  try {
    const record = await prisma.apiKey.findUnique({
      where: { keyHash: hashApiKey(trimmed) },
      select: {
        id: true,
        plan: true,
        accountId: true,
        label: true,
        prefix: true,
        revokedAt: true,
        suspendedAt: true,
        dailyRequestLimit: true,
        monthlyTokenQuota: true,
        account: { select: { plan: true, suspendedAt: true, monthlyTokenQuota: true } },
      },
    });
    if (!record || record.revokedAt || record.suspendedAt || record.account?.suspendedAt) {
      return null;
    }
    return {
      // The account's plan wins: changing a customer's tier must not require
      // touching every key they own.
      plan: getPlan(record.account?.plan ?? record.plan).id,
      id: record.id,
      accountId: record.accountId,
      label: record.label ?? "API key",
      prefix: record.prefix,
      source: "database",
      dailyRequestLimit: record.dailyRequestLimit,
      monthlyTokenQuota: record.monthlyTokenQuota ?? record.account?.monthlyTokenQuota ?? null,
    };
  } catch (error) {
    console.error("[minch] api key lookup failed:", error);
    return null;
  }
}

// Per-instance counters keep static beta keys working without Postgres. They
// reset with the process, which is acceptable for beta traffic only.
const memoryUsage = new Map<string, { day: string; requests: number; tokens: number; knowledgeHits: number; computeCalls: number }>();

function utcDay(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function dayKey(now: Date = new Date()): string {
  return utcDay(now).toISOString().slice(0, 10);
}

function resetsAt(now: Date = new Date()): string {
  const tomorrow = utcDay(now);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return tomorrow.toISOString();
}

function memoryRow(record: ApiKeyRecord) {
  const today = dayKey();
  const existing = memoryUsage.get(record.id);
  if (!existing || existing.day !== today) {
    const fresh = { day: today, requests: 0, tokens: 0, knowledgeHits: 0, computeCalls: 0 };
    memoryUsage.set(record.id, fresh);
    return fresh;
  }
  return existing;
}

export interface UsageDelta {
  requests?: number;
  tokens?: number;
  knowledgeHits?: number;
  computeCalls?: number;
}

/** Increments counters, then reports whether the caller is still within quota. */
export async function consumeQuota(record: ApiKeyRecord, delta: UsageDelta = {}): Promise<QuotaDecision> {
  const plan = getPlan(record.plan);
  const dailyLimit = record.dailyRequestLimit ?? plan.dailyRequests;
  const increment = { requests: delta.requests ?? 1, ...delta };

  if (record.source === "database" && record.monthlyTokenQuota) {
    const spent = await monthlyTokensForKey(record.id);
    if (spent >= record.monthlyTokenQuota) {
      return {
        allowed: false,
        plan: record.plan,
        used: spent,
        limit: record.monthlyTokenQuota,
        remaining: 0,
        resetsAt: nextMonthStart(),
        reason: `Monthly token quota (${record.monthlyTokenQuota}) reached. Top up to continue.`,
      };
    }
  }

  if (record.source === "database" && databaseConfigured) {
    try {
      const day = utcDay();
      const row = await prisma.dailyUsage.upsert({
        where: { apiKeyId_day: { apiKeyId: record.id, day } },
        create: {
          apiKeyId: record.id,
          day,
          requests: increment.requests,
          tokens: increment.tokens ?? 0,
          knowledgeHits: increment.knowledgeHits ?? 0,
          computeCalls: increment.computeCalls ?? 0,
        },
        update: {
          requests: { increment: increment.requests },
          tokens: { increment: increment.tokens ?? 0 },
          knowledgeHits: { increment: increment.knowledgeHits ?? 0 },
          computeCalls: { increment: increment.computeCalls ?? 0 },
        },
      });
      await prisma.apiKey
        .update({
          where: { id: record.id },
          data: { requestsTotal: { increment: increment.requests }, lastUsedAt: new Date() },
        })
        .catch(() => undefined);
      return quotaFromCount(record.plan, row.requests, dailyLimit);
    } catch (error) {
      console.error("[minch] usage write failed, falling back to memory:", error);
    }
  }

  const row = memoryRow(record);
  row.requests += increment.requests;
  row.tokens += increment.tokens ?? 0;
  row.knowledgeHits += increment.knowledgeHits ?? 0;
  row.computeCalls += increment.computeCalls ?? 0;
  return quotaFromCount(record.plan, row.requests, dailyLimit);
}

function nextMonthStart(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

function quotaFromCount(planId: PlanId, used: number, limit: number): QuotaDecision {
  return {
    allowed: used <= limit,
    plan: planId,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    resetsAt: resetsAt(),
    reason: used > limit ? `Daily request limit (${limit}) reached for the ${planId} plan.` : undefined,
  };
}

/** Post-response accounting for tokens and knowledge hits. */
export async function recordUsage(record: ApiKeyRecord, delta: UsageDelta): Promise<void> {
  if (record.source !== "database" || !databaseConfigured) {
    const row = memoryRow(record);
    row.tokens += delta.tokens ?? 0;
    row.knowledgeHits += delta.knowledgeHits ?? 0;
    row.computeCalls += delta.computeCalls ?? 0;
    return;
  }
  try {
    const day = utcDay();
    await prisma.dailyUsage.upsert({
      where: { apiKeyId_day: { apiKeyId: record.id, day } },
      create: {
        apiKeyId: record.id,
        day,
        tokens: delta.tokens ?? 0,
        knowledgeHits: delta.knowledgeHits ?? 0,
        computeCalls: delta.computeCalls ?? 0,
      },
      update: {
        tokens: { increment: delta.tokens ?? 0 },
        knowledgeHits: { increment: delta.knowledgeHits ?? 0 },
        computeCalls: { increment: delta.computeCalls ?? 0 },
      },
    });
    await prisma.apiKey
      .update({
        where: { id: record.id },
        data: { lastUsedAt: new Date(), tokensTotal: { increment: delta.tokens ?? 0 } },
      })
      .catch(() => undefined);
  } catch (error) {
    console.error("[minch] usage update failed:", error);
  }
}

export interface UsageSummary {
  plan: PlanId;
  used: number;
  limit: number;
  remaining: number;
  resetsAt: string;
  tokens: number;
  knowledgeHits: number;
  computeCalls: number;
  keyPrefix: string;
  label: string;
}

export async function usageSummary(record: ApiKeyRecord): Promise<UsageSummary> {
  const plan = getPlan(record.plan);
  let counts = { requests: 0, tokens: 0, knowledgeHits: 0, computeCalls: 0 };

  if (record.source === "database" && databaseConfigured) {
    try {
      const row = await prisma.dailyUsage.findUnique({
        where: { apiKeyId_day: { apiKeyId: record.id, day: utcDay() } },
        select: { requests: true, tokens: true, knowledgeHits: true, computeCalls: true },
      });
      if (row) {
        counts = row;
      }
    } catch (error) {
      console.error("[minch] usage read failed:", error);
    }
  } else {
    const row = memoryRow(record);
    counts = {
      requests: row.requests,
      tokens: row.tokens,
      knowledgeHits: row.knowledgeHits,
      computeCalls: row.computeCalls,
    };
  }

  return {
    plan: plan.id,
    used: counts.requests,
    limit: plan.dailyRequests,
    remaining: Math.max(0, plan.dailyRequests - counts.requests),
    resetsAt: resetsAt(),
    tokens: counts.tokens,
    knowledgeHits: counts.knowledgeHits,
    computeCalls: counts.computeCalls,
    keyPrefix: record.prefix,
    label: record.label,
  };
}
