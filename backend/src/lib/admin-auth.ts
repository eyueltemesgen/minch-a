/**
 * Admin authentication for the R2 pack endpoints, key management and /admin.
 *
 * Two doors, one lock: a shared ADMIN_SECRET (or the older MINCH_ADMIN_TOKEN)
 * sent as a bearer token or `x-admin-secret`, and a logged-in account whose
 * `role` is "admin". Comparisons are timing-safe and length-independent: both
 * sides are hashed first so a length mismatch cannot be observed through timing.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { accountFromRequest, type Account } from "@/lib/devapi/accounts";

export function adminToken(): string {
  return (process.env.ADMIN_SECRET ?? process.env.MINCH_ADMIN_TOKEN ?? "").trim();
}

export function adminConfigured(): boolean {
  return adminToken().length >= 16;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Timing-safe string comparison that never leaks length. */
export function secureEquals(provided: string, expected: string): boolean {
  if (!expected) {
    return false;
  }
  return timingSafeEqual(digest(provided), digest(expected));
}

export function bearerFrom(headers: Headers): string {
  const header = headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? "";
}

export interface AdminCheck {
  ok: boolean;
  status: number;
  message?: string;
  via?: "secret" | "account";
  account?: Account;
}

/** Gate for admin routes: 503 when no secret is set, 401 when the caller fails. */
export function requireAdmin(headers: Headers): AdminCheck {
  if (!adminToken()) {
    return {
      ok: false,
      status: 503,
      message: "Admin access is disabled: ADMIN_SECRET is not configured.",
    };
  }
  const provided = bearerFrom(headers) || (headers.get("x-admin-secret") ?? "").trim();
  if (!secureEquals(provided, adminToken())) {
    return { ok: false, status: 401, message: "Invalid admin token." };
  }
  return { ok: true, status: 200, via: "secret" };
}

/**
 * Admin check that also accepts an admin-role login session, so the dashboard
 * works without pasting a secret into the browser.
 */
export async function requireAdminAccess(headers: Headers): Promise<AdminCheck> {
  const secretCheck = requireAdmin(headers);
  if (secretCheck.ok) return secretCheck;
  const account = await accountFromRequest(headers);
  if (account?.role === "admin") {
    return { ok: true, status: 200, via: "account", account };
  }
  if (secretCheck.status === 503 && !account) {
    return {
      ok: false,
      status: 503,
      message: "Admin access is disabled: set ADMIN_SECRET or sign in with an admin account.",
    };
  }
  return { ok: false, status: 401, message: "Admin credentials required." };
}
