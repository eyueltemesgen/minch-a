/**
 * Developer accounts: password hashing, login sessions and cookie plumbing.
 *
 * Passwords are scrypt-hashed with a per-account salt. Session cookies carry a
 * 32-byte random token and only its SHA-256 digest is stored, so a database dump
 * cannot be replayed as a login. Everything here works on plain `Headers` and
 * returns Set-Cookie strings, which keeps the module testable outside a request.
 */

import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { databaseConfigured, prisma } from "@/lib/prisma";

export const SESSION_COOKIE = "minch_dev_session";
const SESSION_DAYS = 30;
const KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;
const MIN_PASSWORD = 8;

export type AccountRole = "user" | "admin";

export interface Account {
  id: string;
  email: string;
  name: string | null;
  role: AccountRole;
  plan: string;
  creditsEtb: number;
  monthlyTokenQuota: number | null;
  suspendedAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
}

export interface AccountWithSecret extends Account {
  passwordHash: string | null;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const digest = scryptSync(password, salt, KEYLEN, SCRYPT_OPTIONS);
  const { N, r, p } = SCRYPT_OPTIONS;
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${digest.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, digest] = parts as [string, string, string, string, string, string];
  try {
    const expected = Buffer.from(digest, "base64");
    const actual = scryptSync(password, Buffer.from(salt, "base64"), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashSessionToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function toAccount(row: {
  id: string;
  email: string;
  name: string | null;
  role: string;
  plan: string;
  creditsEtb: number;
  monthlyTokenQuota: number | null;
  suspendedAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
}): Account {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role === "admin" ? "admin" : "user",
    plan: row.plan,
    creditsEtb: row.creditsEtb,
    monthlyTokenQuota: row.monthlyTokenQuota,
    suspendedAt: row.suspendedAt,
    lastLoginAt: row.lastLoginAt,
    createdAt: row.createdAt,
  };
}

const ACCOUNT_FIELDS = {
  id: true,
  email: true,
  name: true,
  role: true,
  plan: true,
  creditsEtb: true,
  monthlyTokenQuota: true,
  suspendedAt: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

export type AccountErrorCode =
  | "WEAK_PASSWORD"
  | "EMAIL_TAKEN"
  | "NO_DATABASE"
  | "INVALID_CREDENTIALS"
  | "SUSPENDED";

export class AccountError extends Error {
  readonly code: AccountErrorCode;
  readonly status: number;

  constructor(code: AccountErrorCode, message: string, status = 400) {
    super(message);
    this.name = "AccountError";
    this.code = code;
    this.status = status;
  }
}

export async function createAccount(input: {
  email: string;
  password: string;
  name?: string | null;
}): Promise<Account> {
  if (!databaseConfigured) {
    throw new AccountError("NO_DATABASE", "Account signup needs DATABASE_URL to be configured.", 503);
  }
  if (input.password.length < MIN_PASSWORD) {
    throw new AccountError("WEAK_PASSWORD", `Use at least ${MIN_PASSWORD} characters.`);
  }
  const email = normaliseEmail(input.email);
  try {
    const row = await prisma.developerAccount.create({
      data: {
        email,
        name: input.name?.trim() || null,
        passwordHash: hashPassword(input.password),
      },
      select: ACCOUNT_FIELDS,
    });
    return toAccount(row);
  } catch (error) {
    if (typeof error === "object" && error && (error as { code?: string }).code === "P2002") {
      throw new AccountError("EMAIL_TAKEN", "An account with that email already exists.", 409);
    }
    throw error;
  }
}

export async function findAccountWithSecret(email: string): Promise<AccountWithSecret | null> {
  if (!databaseConfigured) return null;
  const row = await prisma.developerAccount.findUnique({
    where: { email: normaliseEmail(email) },
    select: { ...ACCOUNT_FIELDS, passwordHash: true },
  });
  return row ? { ...toAccount(row), passwordHash: row.passwordHash } : null;
}

export async function checkCredentials(email: string, password: string): Promise<Account> {
  const account = await findAccountWithSecret(email);
  if (!account || !verifyPassword(password, account.passwordHash)) {
    throw new AccountError("INVALID_CREDENTIALS", "Email or password is incorrect.", 401);
  }
  if (account.suspendedAt) {
    throw new AccountError("SUSPENDED", "This account is suspended. Contact support.", 403);
  }
  await prisma.developerAccount
    .update({ where: { id: account.id }, data: { lastLoginAt: new Date() } })
    .catch(() => undefined);
  const { passwordHash: _ignored, ...rest } = account;
  return rest;
}

export async function createSession(
  accountId: string,
  userAgent?: string | null,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await prisma.authSession.create({
    data: {
      accountId,
      tokenHash: hashSessionToken(token),
      userAgent: userAgent?.slice(0, 512) ?? null,
      expiresAt,
    },
  });
  return { token, expiresAt };
}

export async function resolveSession(token: string): Promise<Account | null> {
  if (!token || !databaseConfigured) return null;
  const row = await prisma.authSession.findUnique({
    where: { tokenHash: hashSessionToken(token) },
    select: { revokedAt: true, expiresAt: true, account: { select: ACCOUNT_FIELDS } },
  });
  if (!row || row.revokedAt || row.expiresAt.getTime() < Date.now()) return null;
  if (row.account.suspendedAt) return null;
  return toAccount(row.account);
}

export async function revokeSession(token: string): Promise<void> {
  if (!token || !databaseConfigured) return;
  await prisma.authSession
    .updateMany({ where: { tokenHash: hashSessionToken(token) }, data: { revokedAt: new Date() } })
    .catch(() => undefined);
}

export function readCookie(headers: Headers, name: string): string {
  const header = headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      return decodeURIComponent(part.slice(index + 1).trim());
    }
  }
  return "";
}

export function sessionCookie(token: string, expiresAt: Date): string {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function clearSessionCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export async function accountFromRequest(headers: Headers): Promise<Account | null> {
  return resolveSession(readCookie(headers, SESSION_COOKIE));
}
