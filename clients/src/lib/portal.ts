/**
 * Typed helpers for the developer portal and the admin dashboard. Both pages
 * talk to the backend through the /api rewrite in next.config.ts, so cookies
 * stay same-origin and no CORS dance is needed for the portal itself.
 */

export const PUBLIC_API_URL = "https://minchai-api.vercel.app/v1/chat/completions";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = (data as { error?: { message?: string; code?: string } } | null)?.error;
    throw new ApiError(
      error?.message ?? `Request failed (${response.status})`,
      response.status,
      error?.code ?? "REQUEST_FAILED",
    );
  }
  return data as T;
}

export interface Account {
  id: string;
  email: string;
  name: string | null;
  role: "user" | "admin";
  plan: string;
  creditsEtb: number;
  monthlyTokenQuota: number | null;
  suspendedAt: string | null;
  createdAt: string;
}

export interface PlanInfo {
  id: string;
  name: string;
  priceEtb: number | null;
  period: "month" | null;
  dailyRequests: number;
  rpmLimit: number;
  maxTokensPerRequest: number;
  features: string[];
}

export interface KeyRow {
  id: string;
  label: string | null;
  prefix: string;
  last4: string | null;
  plan?: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  suspendedAt?: string | null;
  requestsTotal: number;
  tokensTotal: number;
  dailyRequestLimit?: number | null;
  monthlyTokenQuota?: number | null;
  requestsToday?: number;
  tokensToday?: number;
  dailyLimit?: number;
  monthlyLimit?: number | null;
  account?: { id: string; email: string; plan: string } | null;
}

export interface Overview {
  account: Account;
  plan: PlanInfo;
  plans: PlanInfo[];
  usage: {
    requests: number;
    tokens: number;
    errors: number;
    languages: Record<string, number>;
    since: string;
  } | null;
  keys: KeyRow[];
  series: { day: string; requests: number; tokens: number }[];
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return "0";
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "never";
  return new Date(iso).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
