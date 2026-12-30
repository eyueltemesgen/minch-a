/** POST /api/auth/register — create a developer account and sign it in. */

import { z } from "zod";
import { createAccount, createSession, sessionCookie } from "@/lib/devapi/accounts";
import { errorJson, handleAccountError, json, readJson } from "@/lib/devapi/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(8).max(200),
  name: z.string().trim().max(200).optional(),
});

export async function POST(request: Request): Promise<Response> {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) {
    return errorJson("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid signup payload.");
  }
  try {
    const account = await createAccount(parsed.data);
    const { token, expiresAt } = await createSession(account.id, request.headers.get("user-agent"));
    return json({ account }, 201, { "set-cookie": sessionCookie(token, expiresAt) });
  } catch (error) {
    return handleAccountError(error);
  }
}
