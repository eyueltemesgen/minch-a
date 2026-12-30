/** POST /api/auth/logout — revoke the session row and clear the cookie. */

import { clearSessionCookie, readCookie, revokeSession, SESSION_COOKIE } from "@/lib/devapi/accounts";
import { json } from "@/lib/devapi/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  await revokeSession(readCookie(request.headers, SESSION_COOKIE));
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
}
