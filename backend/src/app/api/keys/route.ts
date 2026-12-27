/**
 * /api/keys — admin key provisioning and revocation.
 *
 *   GET    ?prefix=minch_live_ab   list keys (hashes never returned)
 *   POST   { email, label?, plan? } create a key; plaintext returned once
 *   PATCH  { id, revoked?, plan? }  revoke or re-plan an existing key
 *   DELETE ?id=minch_...           permanently remove a key
 *
 * Every method requires `Authorization: Bearer $MINCH_ADMIN_TOKEN`.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { generateApiKey } from "@/lib/devapi/keys";
import { getPlan, isPlanId } from "@/lib/devapi/plans";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function gate(request: NextRequest): NextResponse | null {
  const admin = requireAdmin(request.headers);
  if (admin.ok) {
    if (!databaseConfigured) {
      return NextResponse.json(
        {
          error: {
            code: "DATABASE_REQUIRED",
            message: "Key management needs DATABASE_URL. Static keys from MINCH_BETA_KEYS still work.",
          },
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    return null;
  }
  return NextResponse.json(
    { error: { code: admin.status === 401 ? "UNAUTHORIZED" : "ADMIN_DISABLED", message: admin.message } },
    { status: admin.status, headers: { "Cache-Control": "no-store" } },
  );
}

const createSchema = z.object({
  email: z.string().email().max(320),
  label: z.string().max(120).optional(),
  plan: z.string().max(32).default("free_beta"),
  name: z.string().max(200).optional(),
});

const patchSchema = z.object({
  id: z.string().uuid(),
  revoked: z.boolean().optional(),
  plan: z.string().max(32).optional(),
  label: z.string().max(120).optional(),
});

export async function GET(request: NextRequest): Promise<Response> {
  const blocked = gate(request);
  if (blocked) return blocked;

  const prefix = request.nextUrl.searchParams.get("prefix")?.trim();
  try {
    const keys = await prisma.apiKey.findMany({
      where: prefix ? { prefix: { startsWith: prefix } } : undefined,
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        prefix: true,
        label: true,
        plan: true,
        createdAt: true,
        lastUsedAt: true,
        revokedAt: true,
        account: { select: { email: true, name: true } },
      },
    });
    return NextResponse.json(
      { object: "list", data: keys, count: keys.length },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[minch] key list failed:", error);
    return NextResponse.json(
      { error: { code: "DB_ERROR", message: "Could not list keys." } },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  const blocked = gate(request);
  if (blocked) return blocked;

  let payload: z.infer<typeof createSchema>;
  try {
    payload = createSchema.parse(await request.json());
  } catch (error) {
    const message = error instanceof z.ZodError ? (error.issues[0]?.message ?? "Invalid body") : "Invalid JSON";
    return NextResponse.json(
      { error: { code: "INVALID_BODY", message } },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!isPlanId(payload.plan)) {
    return NextResponse.json(
      { error: { code: "INVALID_PLAN", message: `Unknown plan '${payload.plan}'.` } },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { raw, prefix, keyHash } = generateApiKey();
  try {
    const account = await prisma.developerAccount.upsert({
      where: { email: payload.email },
      create: { email: payload.email, name: payload.name ?? null, plan: payload.plan },
      update: { plan: payload.plan, ...(payload.name ? { name: payload.name } : {}) },
      select: { id: true, email: true, plan: true },
    });
    const key = await prisma.apiKey.create({
      data: {
        accountId: account.id,
        label: payload.label ?? "Developer key",
        prefix,
        keyHash,
        plan: payload.plan,
      },
      select: { id: true, prefix: true, label: true, plan: true, createdAt: true },
    });

    return NextResponse.json(
      {
        key: raw,
        warning: "Store this key now — only its SHA-256 hash is kept and it cannot be shown again.",
        record: key,
        account,
        quota: getPlan(payload.plan),
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[minch] key creation failed:", error);
    return NextResponse.json(
      { error: { code: "DB_ERROR", message: "Could not create the key." } },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function PATCH(request: NextRequest): Promise<Response> {
  const blocked = gate(request);
  if (blocked) return blocked;

  let payload: z.infer<typeof patchSchema>;
  try {
    payload = patchSchema.parse(await request.json());
  } catch (error) {
    const message = error instanceof z.ZodError ? (error.issues[0]?.message ?? "Invalid body") : "Invalid JSON";
    return NextResponse.json(
      { error: { code: "INVALID_BODY", message } },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (payload.plan !== undefined && !isPlanId(payload.plan)) {
    return NextResponse.json(
      { error: { code: "INVALID_PLAN", message: `Unknown plan '${payload.plan}'.` } },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const key = await prisma.apiKey.update({
      where: { id: payload.id },
      data: {
        ...(payload.revoked === undefined ? {} : { revokedAt: payload.revoked ? new Date() : null }),
        ...(payload.plan ? { plan: payload.plan } : {}),
        ...(payload.label ? { label: payload.label } : {}),
      },
      select: { id: true, prefix: true, label: true, plan: true, revokedAt: true },
    });
    return NextResponse.json({ ok: true, record: key }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[minch] key update failed:", error);
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "No key with that id." } },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function DELETE(request: NextRequest): Promise<Response> {
  const blocked = gate(request);
  if (blocked) return blocked;

  const id = request.nextUrl.searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json(
      { error: { code: "INVALID_BODY", message: "Pass ?id=<key id>." } },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    await prisma.apiKey.delete({ where: { id } });
    return NextResponse.json({ ok: true, deleted: id }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[minch] key delete failed:", error);
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "No key with that id." } },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
}
