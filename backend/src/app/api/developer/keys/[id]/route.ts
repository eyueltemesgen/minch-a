/**
 * /api/developer/keys/:id — rename or revoke one of the account's own keys.
 *
 *   PATCH  { label }  rename
 *   DELETE            revoke (soft: the hash stays so usage history keeps its key)
 */

import { z } from "zod";
import { errorJson, json, readJson, requireAccount } from "@/lib/devapi/http";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({ label: z.string().trim().min(1).max(120) });

type Context = { params: Promise<{ id: string }> };

async function ownedKey(accountId: string, id: string) {
  return prisma.apiKey.findFirst({ where: { id, accountId }, select: { id: true, revokedAt: true } });
}

export async function PATCH(request: Request, context: Context): Promise<Response> {
  const { account, response } = await requireAccount(request.headers);
  if (!account) return response;
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Keys need DATABASE_URL.", 503);

  const { id } = await context.params;
  if (!(await ownedKey(account.id, id))) return errorJson("NOT_FOUND", "Key not found.", 404);

  const parsed = patchSchema.safeParse(await readJson(request));
  if (!parsed.success) return errorJson("INVALID_REQUEST", "Give the key a short name.");

  const key = await prisma.apiKey.update({
    where: { id },
    data: { label: parsed.data.label },
    select: { id: true, label: true, prefix: true, last4: true, revokedAt: true },
  });
  return json({ key });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const { account, response } = await requireAccount(request.headers);
  if (!account) return response;
  if (!databaseConfigured) return errorJson("NO_DATABASE", "Keys need DATABASE_URL.", 503);

  const { id } = await context.params;
  if (!(await ownedKey(account.id, id))) return errorJson("NOT_FOUND", "Key not found.", 404);

  await prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
  return json({ ok: true, id });
}
