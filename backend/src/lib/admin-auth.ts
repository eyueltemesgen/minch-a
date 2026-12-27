/**
 * Admin authentication for the R2 pack endpoints and developer-key management.
 *
 * Comparison is timing-safe and length-independent: both sides are hashed first
 * so a length mismatch cannot be observed through response timing.
 */

import { createHash, timingSafeEqual } from "node:crypto";

export function adminToken(): string {
  return (process.env.MINCH_ADMIN_TOKEN ?? "").trim();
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
}

/** Gate for admin routes: 503 when unset, 401 when the token is wrong. */
export function requireAdmin(headers: Headers): AdminCheck {
  if (!adminToken()) {
    return {
      ok: false,
      status: 503,
      message: "Admin access is disabled: MINCH_ADMIN_TOKEN is not configured.",
    };
  }
  if (!secureEquals(bearerFrom(headers), adminToken())) {
    return { ok: false, status: 401, message: "Invalid admin token." };
  }
  return { ok: true, status: 200 };
}
