"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, apiFetch, formatDate, formatNumber, type KeyRow } from "@/lib/portal";

const card = "rounded-2xl border border-line bg-surface p-5";
const label = "text-xs uppercase tracking-wide text-muted";
const input =
  "w-full rounded-xl border border-line bg-elevated px-3 py-2 text-sm text-ink outline-none focus:border-gold";
const button =
  "rounded-xl bg-gold px-4 py-2 text-sm font-semibold text-obsidian transition hover:opacity-90 disabled:opacity-50";
const ghost =
  "rounded-xl border border-line px-3 py-2 text-sm text-ink transition hover:border-gold disabled:opacity-50";

interface OverviewResponse {
  system: {
    time: string;
    database: { configured: boolean; reachable: boolean; latencyMs: number | null };
    inference: {
      configured: boolean;
      url: string | null;
      model: string | null;
      reachable: boolean;
      latencyMs: number | null;
      status: number | null;
      anyConfigured: boolean;
      providers: { id: string; label: string; model: string }[];
    };
    modelPointer: { key?: string; model?: string; note?: string; updatedAt?: string; size?: number } | null;
    knowledge: { entries: number; source: string };
    mockProvider: boolean;
  };
  analytics: {
    requests24h: number;
    requests7d: number;
    tokens24h: number;
    tokens7d: number;
    errors7d: number;
    errorRate: number;
    activeAccounts7d: number;
    activeKeys24h: number;
    totalAccounts: number;
    totalKeys: number;
    signups7d: number;
    languages: { language: string; count: number }[];
    topKeys: { id: string; label: string | null; prefix: string; accountEmail: string | null; requests: number; tokens: number }[];
    feedback: { pending: number; approved: number; up: number; down: number };
  };
  admin: { via: "secret" | "account"; email: string | null };
}

interface FeedbackItem {
  id: string;
  createdAt: string;
  rating: "UP" | "DOWN";
  language: string;
  comment: string | null;
  promptText: string | null;
  responseText: string | null;
  model: string | null;
  provider: string | null;
  approved: boolean;
  conversationId: string;
}

interface AccountRow {
  id: string;
  email: string;
  name: string | null;
  role: string;
  plan: string;
  creditsEtb: number;
  monthlyTokenQuota: number | null;
  suspendedAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  _count: { keys: number };
}

const SECRET_KEY = "minch_admin_secret";

export function AdminDashboard() {
  const [secret, setSecret] = useState("");
  const [authed, setAuthed] = useState(false);
  const [error, setError] = useState("");
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [feedback, setFeedback] = useState<FeedbackItem[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [ratingFilter, setRatingFilter] = useState<"all" | "up" | "down">("all");
  const [approvedFilter, setApprovedFilter] = useState<"all" | "0" | "1">("0");

  useEffect(() => {
    const saved = window.sessionStorage.getItem(SECRET_KEY) ?? "";
    if (saved) setSecret(saved);
  }, []);

  const call = useCallback(
    <T,>(path: string, init: RequestInit = {}, useSecret = secret): Promise<T> =>
      apiFetch<T>(path, {
        ...init,
        headers: {
          ...(useSecret ? { "x-admin-secret": useSecret } : {}),
          ...(init.headers ?? {}),
        },
      }),
    [secret],
  );

  const load = useCallback(
    async (useSecret = secret) => {
      setError("");
      try {
        const [overviewData, feedbackData, accountData, keyData] = await Promise.all([
          call<OverviewResponse>("/api/admin/overview", {}, useSecret),
          call<{ items: FeedbackItem[] }>(
            `/api/admin/feedback?rating=${ratingFilter}&approved=${approvedFilter}&limit=60`,
            {},
            useSecret,
          ),
          call<{ accounts: AccountRow[] }>("/api/admin/accounts", {}, useSecret),
          call<{ keys: KeyRow[] }>("/api/admin/keys", {}, useSecret),
        ]);
        setOverview(overviewData);
        setFeedback(feedbackData.items);
        setAccounts(accountData.accounts);
        setKeys(keyData.keys);
        setAuthed(true);
        if (useSecret) window.sessionStorage.setItem(SECRET_KEY, useSecret);
      } catch (cause) {
        setAuthed(false);
        setError(cause instanceof ApiError ? cause.message : "Could not load the dashboard.");
      }
    },
    [approvedFilter, call, ratingFilter, secret],
  );

  useEffect(() => {
    if (secret) void load(secret);
  }, [secret, load]);

  if (!authed) {
    return (
      <div className="mx-auto w-full max-w-md px-4 py-16">
        <form
          className={card}
          onSubmit={(event) => {
            event.preventDefault();
            void load(secret);
          }}
        >
          <h1 className="text-2xl font-semibold">Minch AI Admin</h1>
          <p className="mt-1 text-sm text-muted">
            Paste the ADMIN_SECRET, or sign in on the developers page with an admin account.
          </p>
          <input
            className={`${input} mt-4`}
            type="password"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            placeholder="ADMIN_SECRET"
          />
          {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}
          <button className={`${button} mt-4 w-full`} type="submit">
            Open dashboard
          </button>
          <p className="mt-3 text-xs text-muted">
            The secret is kept in this tab only (sessionStorage), never in a cookie.
          </p>
        </form>
      </div>
    );
  }

  const system = overview?.system;
  const analytics = overview?.analytics;

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-10">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className={label}>Minch AI control centre</p>
          <h1 className="text-3xl font-semibold">Admin</h1>
          <p className="mt-1 text-sm text-muted">
            {overview?.admin.via === "account" ? `signed in as ${overview.admin.email}` : "shared secret"} ·{" "}
            {formatDate(overview?.system.time)}
          </p>
        </div>
        <div className="flex gap-2">
          <button className={ghost} onClick={() => void load()}>
            Refresh
          </button>
          <button
            className={ghost}
            onClick={() => {
              window.sessionStorage.removeItem(SECRET_KEY);
              setSecret("");
              setAuthed(false);
            }}
          >
            Lock
          </button>
        </div>
      </header>

      {error ? (
        <p className="mb-6 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </p>
      ) : null}

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <HealthCard
          title="Inference server"
          ok={Boolean(system?.inference.reachable)}
          primary={
            system?.inference.reachable
              ? `${system.inference.latencyMs ?? 0} ms`
              : system?.inference.configured
                ? `unreachable${system.inference.status ? ` (${system.inference.status})` : ""}`
                : "not configured"
          }
          detail={system?.inference.url ?? "SELF_HOSTED_LLM_URL is empty"}
        />
        <HealthCard
          title="Supabase Postgres"
          ok={Boolean(system?.database.reachable)}
          primary={system?.database.reachable ? `${system.database.latencyMs ?? 0} ms` : "unreachable"}
          detail={system?.database.configured ? "DATABASE_URL set" : "DATABASE_URL missing"}
        />
        <HealthCard
          title="Model pointer (R2)"
          ok={Boolean(system?.modelPointer)}
          primary={system?.modelPointer?.model ?? "none"}
          detail={system?.modelPointer?.note ?? system?.modelPointer?.key ?? "models/latest.json not readable"}
        />
        <HealthCard
          title="Knowledge packs"
          ok={Boolean(system?.knowledge.entries)}
          primary={`${formatNumber(system?.knowledge.entries)} entries`}
          detail={`source: ${system?.knowledge.source ?? "unknown"} · mock: ${String(system?.mockProvider)}`}
        />
      </section>

      <section className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Stat title="Requests 24h" value={formatNumber(analytics?.requests24h)} />
        <Stat title="Tokens 24h" value={formatNumber(analytics?.tokens24h)} />
        <Stat title="Error rate 7d" value={`${analytics?.errorRate ?? 0}%`} hint={`${formatNumber(analytics?.errors7d)} failed`} />
        <Stat title="Active accounts 7d" value={formatNumber(analytics?.activeAccounts7d)} hint={`${formatNumber(analytics?.totalAccounts)} total`} />
      </section>

      <section className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className={card}>
          <p className={label}>Languages (7 days)</p>
          <div className="mt-3 space-y-2">
            {(analytics?.languages ?? []).length === 0 ? (
              <p className="text-sm text-muted">No traffic recorded yet.</p>
            ) : (
              (analytics?.languages ?? []).map((row) => {
                const total = Math.max(1, analytics?.requests7d ?? 1);
                return (
                  <div key={row.language}>
                    <div className="flex justify-between text-sm text-muted">
                      <span>{row.language}</span>
                      <span>{formatNumber(row.count)}</span>
                    </div>
                    <div className="mt-1 h-1.5 w-full rounded-full bg-elevated">
                      <div className="h-full rounded-full bg-emerald" style={{ width: `${Math.round((row.count / total) * 100)}%` }} />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className={card}>
          <p className={label}>Top keys (7 days)</p>
          <table className="mt-3 w-full text-left text-sm">
            <tbody>
              {(analytics?.topKeys ?? []).length === 0 ? (
                <tr>
                  <td className="py-4 text-muted">No key traffic yet.</td>
                </tr>
              ) : (
                (analytics?.topKeys ?? []).map((row) => (
                  <tr key={row.id} className="border-t border-line">
                    <td className="py-2">
                      {row.label ?? "Key"}
                      <span className="ml-2 font-mono text-xs text-muted">{row.prefix}</span>
                    </td>
                    <td className="py-2 text-muted">{row.accountEmail ?? "—"}</td>
                    <td className="py-2 text-right">{formatNumber(row.requests)}</td>
                    <td className="py-2 text-right text-muted">{formatNumber(row.tokens)} tok</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`${card} mt-6`}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className={label}>Quality queue</p>
            <h2 className="text-xl font-semibold">Training feedback</h2>
            <p className="mt-1 text-sm text-muted">
              {formatNumber(analytics?.feedback.pending)} pending · {formatNumber(analytics?.feedback.approved)} approved ·{" "}
              {formatNumber(analytics?.feedback.up)} up / {formatNumber(analytics?.feedback.down)} down
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {(["0", "1", "all"] as const).map((value) => (
              <button
                key={value}
                className={approvedFilter === value ? button : ghost}
                onClick={() => setApprovedFilter(value)}
              >
                {value === "0" ? "Pending" : value === "1" ? "Approved" : "All"}
              </button>
            ))}
            {(["all", "up", "down"] as const).map((value) => (
              <button key={value} className={ratingFilter === value ? button : ghost} onClick={() => setRatingFilter(value)}>
                {value === "all" ? "Any rating" : value === "up" ? "👍" : "👎"}
              </button>
            ))}
            <button className={button} onClick={() => void exportJsonl(secret)}>
              Export approved to JSONL
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          {feedback.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">Nothing in this filter.</p>
          ) : (
            feedback.map((item) => (
              <article key={item.id} className="rounded-xl border border-line bg-elevated p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                  <span>
                    {item.rating === "UP" ? "👍" : "👎"} {item.language} · {item.provider ?? "unknown"} ·{" "}
                    {formatDate(item.createdAt)}
                  </span>
                  <span>{item.approved ? "approved" : "pending"}</span>
                </div>
                <p className="mt-2 text-sm font-medium">{item.promptText ?? "(prompt not captured)"}</p>
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{item.responseText ?? "(answer not captured)"}</p>
                {item.comment ? <p className="mt-1 text-xs text-gold">“{item.comment}”</p> : null}
                <div className="mt-3 flex gap-2">
                  <button
                    className={ghost}
                    onClick={async () => {
                      await call(`/api/admin/feedback/${item.id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ approved: !item.approved }),
                      });
                      await load();
                    }}
                  >
                    {item.approved ? "Unapprove" : "Approve for training"}
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      <section className={`${card} mt-6`}>
        <p className={label}>Customers</p>
        <h2 className="text-xl font-semibold">Accounts</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="py-2">Email</th>
                <th className="py-2">Plan</th>
                <th className="py-2">Credits ETB</th>
                <th className="py-2">Monthly tokens</th>
                <th className="py-2">Keys</th>
                <th className="py-2">Joined</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {accounts.map((account) => (
                <tr key={account.id} className="border-t border-line">
                  <td className="py-2">
                    {account.email}
                    {account.role === "admin" ? <span className="ml-2 text-xs text-gold">admin</span> : null}
                    {account.suspendedAt ? <span className="ml-2 text-xs text-red-300">suspended</span> : null}
                  </td>
                  <td className="py-2">
                    <select
                      className="rounded-lg border border-line bg-elevated px-2 py-1 text-xs"
                      value={account.plan}
                      onChange={(event) =>
                        void call(`/api/admin/accounts/${account.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ plan: event.target.value }),
                        }).then(() => load())
                      }
                    >
                      {["free_beta", "builder_etb", "campus_etb"].map((plan) => (
                        <option key={plan} value={plan}>
                          {plan}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2">
                    <input
                      className="w-24 rounded-lg border border-line bg-elevated px-2 py-1 text-xs"
                      defaultValue={account.creditsEtb}
                      type="number"
                      min={0}
                      onBlur={(event) =>
                        void call(`/api/admin/accounts/${account.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ creditsEtb: Number(event.target.value) }),
                        }).then(() => load())
                      }
                    />
                  </td>
                  <td className="py-2">
                    <input
                      className="w-28 rounded-lg border border-line bg-elevated px-2 py-1 text-xs"
                      defaultValue={account.monthlyTokenQuota ?? ""}
                      placeholder="unmetered"
                      type="number"
                      min={0}
                      onBlur={(event) =>
                        void call(`/api/admin/accounts/${account.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({
                            monthlyTokenQuota: event.target.value === "" ? null : Number(event.target.value),
                          }),
                        }).then(() => load())
                      }
                    />
                  </td>
                  <td className="py-2">{account._count.keys}</td>
                  <td className="py-2 text-muted">{formatDate(account.createdAt)}</td>
                  <td className="py-2 text-right">
                    <button
                      className={ghost}
                      onClick={() =>
                        void call(`/api/admin/accounts/${account.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ suspended: !account.suspendedAt }),
                        }).then(() => load())
                      }
                    >
                      {account.suspendedAt ? "Restore" : "Suspend"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`${card} mt-6`}>
        <p className={label}>Keys</p>
        <h2 className="text-xl font-semibold">All API keys</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="py-2">Key</th>
                <th className="py-2">Owner</th>
                <th className="py-2">Requests</th>
                <th className="py-2">Tokens</th>
                <th className="py-2">Last used</th>
                <th className="py-2">State</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {keys.map((key) => (
                <tr key={key.id} className="border-t border-line">
                  <td className="py-2">
                    {key.label ?? "Key"}
                    <span className="ml-2 font-mono text-xs text-muted">
                      {key.prefix}…{key.last4 ?? "????"}
                    </span>
                  </td>
                  <td className="py-2 text-muted">{key.account?.email ?? "—"}</td>
                  <td className="py-2">{formatNumber(key.requestsTotal)}</td>
                  <td className="py-2">{formatNumber(key.tokensTotal)}</td>
                  <td className="py-2 text-muted">{formatDate(key.lastUsedAt)}</td>
                  <td className="py-2 text-xs">
                    {key.revokedAt ? (
                      <span className="text-red-300">revoked</span>
                    ) : key.suspendedAt ? (
                      <span className="text-gold">suspended</span>
                    ) : (
                      <span className="text-emerald">active</span>
                    )}
                  </td>
                  <td className="py-2 text-right">
                    {key.revokedAt ? null : (
                      <div className="flex justify-end gap-2">
                        <button
                          className={ghost}
                          onClick={() =>
                            void call(`/api/admin/keys/${key.id}`, {
                              method: "PATCH",
                              body: JSON.stringify({ suspended: !key.suspendedAt }),
                            }).then(() => load())
                          }
                        >
                          {key.suspendedAt ? "Resume" : "Suspend"}
                        </button>
                        <button
                          className={ghost}
                          onClick={() =>
                            void call(`/api/admin/keys/${key.id}`, { method: "DELETE" }).then(() => load())
                          }
                        >
                          Revoke
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function HealthCard({
  title,
  ok,
  primary,
  detail,
}: {
  title: string;
  ok: boolean;
  primary: string;
  detail: string;
}) {
  return (
    <div className={card}>
      <div className="flex items-center justify-between">
        <p className={label}>{title}</p>
        <span className={`h-2.5 w-2.5 rounded-full ${ok ? "bg-emerald" : "bg-red-400"}`} />
      </div>
      <p className="mt-2 text-lg font-semibold">{primary}</p>
      <p className="mt-1 break-all text-xs text-muted">{detail}</p>
    </div>
  );
}

function Stat({ title, value, hint }: { title: string; value: string; hint?: string }) {
  return (
    <div className={card}>
      <p className={label}>{title}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

async function exportJsonl(secret: string): Promise<void> {
  const response = await fetch("/api/admin/feedback/export", {
    headers: secret ? { "x-admin-secret": secret } : {},
  });
  if (!response.ok) return;
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `minch-feedback-${new Date().toISOString().slice(0, 10)}.jsonl`;
  link.click();
  URL.revokeObjectURL(url);
}
