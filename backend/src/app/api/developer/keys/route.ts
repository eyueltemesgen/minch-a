/**
 * /api/developer/keys — self-serve API keys for the signed-in account.
 *
 *   GET  list keys (hash never leaves the server; only prefix and last4)
 *   POST { label } create a key; the plaintext is returned exactly once
 */

import { z } from "zod";
import { generateApiKey, hashApiKey } from "@/lib/devapi/keys";
import { getPlan } from "@/lib/devapi/plans";
import { errorJson, json, readJson, requireAccount } from "@/lib/devapi/http";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_KEYS = 10;

const createSchema = z.object({
  label: z.string().trim().min(1).max(120).default("Default key"),
});

export async function GET(request: Request): Promise<Response> {
  const { account, response } = await requireAccount(request.headers);
  if (!account) return response;
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Keys need DATABASE_URL.", 503);

  const keys = await prisma.apiKey.findMany({
    where: { accountId: account.id },
    orderBy: { createdAt: "desc" },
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
    },
  });
  return json({ keys, plan: getPlan(account.plan) });
}

export async function POST(request: Request): Promise<Response> {
  const { account, response } = await requireAccount(request.headers);
  if (!account) return response;
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Keys need DATABASE_URL.", 503);

  const parsed = createSchema.safeParse((await readJson(request)) ?? {});
  if (!parsed.success) return errorJson("INVALID_REQUEST", "Give the key a short name.");

  const existing = await prisma.apiKey.count({ where: { accountId: account.id, revokedAt: null } });
  if (existing >= MAX_KEYS) {
    return errorJson("KEY_LIMIT", `You already have ${MAX_KEYS} active keys. Revoke one first.`, 409);
  }

  const { raw, prefix, keyHash } = generateApiKey();
  const key = await prisma.apiKey.create({
    data: {
      accountId: account.id,
      label: parsed.data.label,
      prefix,
      last4: raw.slice(-4),
      keyHash,
      plan: account.plan,
    },
    select: { id: true, label: true, prefix: true, last4: true, plan: true, createdAt: true },
  });
  // The only time the plaintext exists outside the caller's browser.
  return json({ key, secret: raw, hashPrefix: hashApiKey(raw).slice(0, 8) }, 201);
}
