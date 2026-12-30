/** POST /api/auth/login — exchange email + password for a session cookie. */

import { z } from "zod";
import { checkCredentials, createSession, sessionCookie } from "@/lib/devapi/accounts";
import { errorJson, handleAccountError, json, readJson } from "@/lib/devapi/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(200),
});

export async function POST(request: Request): Promise<Response> {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) {
    return errorJson("INVALID_REQUEST", "Email and password are required.");
  }
  try {
    const account = await checkCredentials(parsed.data.email, parsed.data.password);
    const { token, expiresAt } = await createSession(account.id, request.headers.get("user-agent"));
    return json({ account }, 200, { "set-cookie": sessionCookie(token, expiresAt) });
  } catch (error) {
    return handleAccountError(error);
  }
}
