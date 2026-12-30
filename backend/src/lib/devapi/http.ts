/**
 * Small helpers shared by the portal and admin routes: one JSON envelope, one
 * error shape, and one place that turns a thrown AccountError into a response.
 */

import { NextResponse } from "next/server";
import { AccountError, accountFromRequest, type Account } from "./accounts";

export function json(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

export function errorJson(code: string, message: string, status = 400): NextResponse {
  return json({ error: { code, message } }, status);
}

export function handleAccountError(error: unknown): NextResponse {
  if (error instanceof AccountError) {
    return errorJson(error.code, error.message, error.status);
  }
  console.error("[minch] account route failed:", error);
  return errorJson("INTERNAL_ERROR", "Something went wrong.", 500);
}

export async function requireAccount(
  headers: Headers,
): Promise<{ account: Account; response?: undefined } | { account?: undefined; response: NextResponse }> {
  const account = await accountFromRequest(headers);
  if (!account) {
    return { response: errorJson("UNAUTHENTICATED", "Sign in to continue.", 401) };
  }
  return { account };
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
