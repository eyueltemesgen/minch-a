/** GET /api/auth/me — the signed-in account, or null. */

import { accountFromRequest } from "@/lib/devapi/accounts";
import { json } from "@/lib/devapi/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const account = await accountFromRequest(request.headers);
  return json({ account });
}
