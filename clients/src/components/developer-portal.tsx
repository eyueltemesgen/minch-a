"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  apiFetch,
  copyText,
  formatDate,
  formatNumber,
  PUBLIC_API_URL,
  type Account,
  type KeyRow,
  type Overview,
} from "@/lib/portal";

const MODELS = ["minch-1.0-pro", "minch-1.0-flash"];

const card = "rounded-2xl border border-line bg-surface p-5";
const label = "text-xs uppercase tracking-wide text-muted";
const input =
  "w-full rounded-xl border border-line bg-elevated px-3 py-2 text-sm text-ink outline-none focus:border-gold";
const button =
  "rounded-xl bg-gold px-4 py-2 text-sm font-semibold text-obsidian transition hover:opacity-90 disabled:opacity-50";
const ghost =
  "rounded-xl border border-line px-3 py-2 text-sm text-ink transition hover:border-gold disabled:opacity-50";

export function DeveloperPortal() {
  const [me, setMe] = useState<Account | null>(null);
  const [checking, setChecking] = useState(true);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState("");

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await apiFetch<Overview>("/api/developer/overview"));
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not load your workspace.");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    apiFetch<{ account: Account | null }>("/api/auth/me")
      .then((data) => {
        if (!alive) return;
        setMe(data.account);
        if (data.account) void loadOverview();
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setChecking(false);
      });
    return () => {
      alive = false;
    };
  }, [loadOverview]);

  if (checking) {
    return <p className="p-10 text-center text-muted">Loading your workspace…</p>;
  }

  if (!me) {
    return (
      <div className="mx-auto w-full max-w-md px-4 py-16">
        <AuthCard
          onSignedIn={(account) => {
            setMe(account);
            void loadOverview();
          }}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className={label}>Minch AI for developers</p>
          <h1 className="text-3xl font-semibold">API workspace</h1>
          <p className="mt-1 text-sm text-muted">
            {me.email} · {overview?.plan.name ?? me.plan}
          </p>
        </div>
        <div className="flex gap-2">
          <Link className={ghost} href="/">
            Back to chat
          </Link>
          <button
            className={ghost}
            onClick={async () => {
              await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
              setMe(null);
              setOverview(null);
            }}
          >
            Sign out
          </button>
        </div>
      </header>

      {error ? (
        <p className="mb-6 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <TierCard overview={overview} />
        <UsagePanel overview={overview} />
        <QuotaCard overview={overview} />
      </div>

      <KeysSection keys={overview?.keys ?? []} onChanged={loadOverview} onError={setError} />

      <Playground defaultKey="" />

      <Docs />
    </div>
  );
}

function AuthCard({ onSignedIn }: { onSignedIn: (account: Account) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const body = mode === "login" ? { email, password } : { email, password, name };
      const data = await apiFetch<{ account: Account }>(path, {
        method: "POST",
        body: JSON.stringify(body),
      });
      onSignedIn(data.account);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not sign you in.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={card}>
      <h1 className="text-2xl font-semibold">Minch AI Developers</h1>
      <p className="mt-1 text-sm text-muted">
        Build Ethiopian-language apps on the Minch API. Free tier, no card needed.
      </p>

      <div className="mt-5 flex gap-2">
        {(["login", "register"] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => setMode(value)}
            className={
              mode === value
                ? "rounded-xl bg-gold px-3 py-1.5 text-sm font-semibold text-obsidian"
                : "rounded-xl border border-line px-3 py-1.5 text-sm text-muted"
            }
          >
            {value === "login" ? "Sign in" : "Create account"}
          </button>
        ))}
      </div>

      <div className="mt-4 space-y-3">
        {mode === "register" ? (
          <label className="block">
            <span className={label}>Name</span>
            <input
              className={input}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Abebe Bekele"
            />
          </label>
        ) : null}
        <label className="block">
          <span className={label}>Email</span>
          <input
            className={input}
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
          />
        </label>
        <label className="block">
          <span className={label}>Password</span>
          <input
            className={input}
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="At least 8 characters"
          />
        </label>
      </div>

      {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}

      <button className={`${button} mt-5 w-full`} disabled={busy} type="submit">
        {busy ? "Working…" : mode === "login" ? "Sign in" : "Create account"}
      </button>
    </form>
  );
}

function TierCard({ overview }: { overview: Overview | null }) {
  const [notice, setNotice] = useState("");
  const plan = overview?.plan;
  const credits = overview?.account.creditsEtb ?? 0;

  return (
    <section className={card}>
      <p className={label}>Plan</p>
      <h2 className="mt-1 text-xl font-semibold">{plan?.name ?? "Free Beta"}</h2>
      <p className="mt-1 text-sm text-muted">
        {plan?.priceEtb ? `ETB ${formatNumber(plan.priceEtb)} / ${plan.period}` : "No charge while in beta"}
      </p>

      <div className="mt-4 rounded-xl border border-line bg-elevated p-3">
        <p className={label}>Credit balance</p>
        <p className="text-2xl font-semibold text-gold">ETB {formatNumber(credits)}</p>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          className={ghost}
          onClick={() => setNotice("Chapa checkout is not wired yet — this is the integration hook.")}
        >
          Top up · Chapa
        </button>
        <button
          className={ghost}
          onClick={() => setNotice("Telebirr checkout is not wired yet — this is the integration hook.")}
        >
          Top up · Telebirr
        </button>
      </div>
      {notice ? <p className="mt-2 text-xs text-muted">{notice}</p> : null}

      <ul className="mt-4 space-y-1 text-xs text-muted">
        {(plan?.features ?? []).map((feature) => (
          <li key={feature}>· {feature}</li>
        ))}
      </ul>
    </section>
  );
}

function UsagePanel({ overview }: { overview: Overview | null }) {
  const usage = overview?.usage;
  const series = overview?.series ?? [];
  const peak = Math.max(1, ...series.map((point) => point.requests));
  const languages = useMemo(() => Object.entries(usage?.languages ?? {}), [usage]);

  return (
    <section className={card}>
      <p className={label}>This month</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Metric title="Requests" value={formatNumber(usage?.requests)} />
        <Metric title="Tokens" value={formatNumber(usage?.tokens)} />
        <Metric title="Errors" value={formatNumber(usage?.errors)} />
        <Metric title="Languages" value={String(languages.length)} />
      </div>

      <div className="mt-4 flex h-20 items-end gap-1">
        {series.length === 0 ? (
          <p className="text-xs text-muted">No requests yet. Try the playground below.</p>
        ) : (
          series.map((point) => (
            <div
              key={point.day}
              title={`${point.day}: ${point.requests} requests`}
              className="flex-1 rounded-t bg-gold/70"
              style={{ height: `${Math.max(6, (point.requests / peak) * 100)}%` }}
            />
          ))
        )}
      </div>

      <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted">
        {languages.map(([language, count]) => (
          <span key={language} className="rounded-lg border border-line px-2 py-1">
            {language}: {count}
          </span>
        ))}
      </div>
    </section>
  );
}

function QuotaCard({ overview }: { overview: Overview | null }) {
  const plan = overview?.plan;
  const requests = overview?.usage?.requests ?? 0;
  const tokens = overview?.usage?.tokens ?? 0;
  const tokenLimit = overview?.account.monthlyTokenQuota ?? null;
  const requestPct = plan ? Math.min(100, Math.round((requests / Math.max(1, plan.dailyRequests * 30)) * 100)) : 0;
  const tokenPct = tokenLimit ? Math.min(100, Math.round((tokens / tokenLimit) * 100)) : 0;

  return (
    <section className={card}>
      <p className={label}>Limits</p>
      <div className="mt-2 space-y-3 text-sm">
        <div>
          <div className="flex justify-between text-muted">
            <span>Daily requests</span>
            <span>{formatNumber(plan?.dailyRequests)}</span>
          </div>
          <Bar value={requestPct} />
        </div>
        <div className="flex justify-between text-muted">
          <span>Rate limit</span>
          <span>{plan?.rpmLimit ?? 0} req/min</span>
        </div>
        <div>
          <div className="flex justify-between text-muted">
            <span>Monthly tokens</span>
            <span>{tokenLimit ? formatNumber(tokenLimit) : "unmetered"}</span>
          </div>
          <Bar value={tokenPct} />
        </div>
        <div className="flex justify-between text-muted">
          <span>Max tokens / request</span>
          <span>{formatNumber(plan?.maxTokensPerRequest)}</span>
        </div>
      </div>
    </section>
  );
}

function Bar({ value }: { value: number }) {
  return (
    <div className="mt-1 h-1.5 w-full rounded-full bg-elevated">
      <div className="h-full rounded-full bg-emerald" style={{ width: `${value}%` }} />
    </div>
  );
}

function Metric({ title, value }: { title: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-elevated p-3">
      <p className={label}>{title}</p>
      <p className="text-lg font-semibold">{value}</p>
    </div>
  );
}

function KeysSection({
  keys,
  onChanged,
  onError,
}: {
  keys: KeyRow[];
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState("My app");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const create = async () => {
    setBusy(true);
    onError("");
    try {
      const data = await apiFetch<{ secret: string }>("/api/developer/keys", {
        method: "POST",
        body: JSON.stringify({ label: name }),
      });
      setSecret(data.secret);
      await onChanged();
    } catch (cause) {
      onError(cause instanceof ApiError ? cause.message : "Could not create a key.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    try {
      await apiFetch(`/api/developer/keys/${id}`, { method: "DELETE" });
      await onChanged();
    } catch (cause) {
      onError(cause instanceof ApiError ? cause.message : "Could not revoke the key.");
    }
  };

  return (
    <section className={`${card} mt-6`}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className={label}>API keys</p>
          <h2 className="text-xl font-semibold">Keys</h2>
        </div>
        <div className="flex gap-2">
          <input className={input} value={name} onChange={(event) => setName(event.target.value)} placeholder="Key name" />
          <button className={button} onClick={create} disabled={busy}>
            {busy ? "Creating…" : "Create key"}
          </button>
        </div>
      </div>

      {secret ? (
        <div className="mt-4 rounded-xl border border-emerald/40 bg-emerald/10 p-4">
          <p className="text-sm font-semibold text-emerald">Copy this key now — it is shown once.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="break-all rounded-lg bg-obsidian px-3 py-2 text-xs">{secret}</code>
            <button
              className={ghost}
              onClick={async () => {
                setCopied(await copyText(secret));
                setTimeout(() => setCopied(false), 2000);
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button className={ghost} onClick={() => setSecret("")}>
              Done
            </button>
          </div>
        </div>
      ) : null}

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="py-2">Name</th>
              <th className="py-2">Key</th>
              <th className="py-2">Today</th>
              <th className="py-2">Tokens</th>
              <th className="py-2">Last used</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {keys.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-muted">
                  No keys yet. Create one to start calling the API.
                </td>
              </tr>
            ) : (
              keys.map((key) => (
                <tr key={key.id} className="border-t border-line">
                  <td className="py-3">{key.label ?? "Key"}</td>
                  <td className="py-3 font-mono text-xs text-muted">
                    {key.prefix}…{key.last4 ?? "????"}
                  </td>
                  <td className="py-3">
                    {formatNumber(key.requestsToday)} / {formatNumber(key.dailyLimit)}
                  </td>
                  <td className="py-3">{formatNumber(key.tokensTotal)}</td>
                  <td className="py-3 text-muted">{formatDate(key.lastUsedAt)}</td>
                  <td className="py-3 text-right">
                    {key.revokedAt ? (
                      <span className="text-xs text-red-300">revoked</span>
                    ) : (
                      <button className={ghost} onClick={() => revoke(key.id)}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Playground({ defaultKey }: { defaultKey: string }) {
  const [apiKey, setApiKey] = useState(defaultKey);
  const [prompt, setPrompt] = useState("ሰላም! ስለ ኢትዮጵያ ቡና በአጭሩ ንገረኝ።");
  const [model, setModel] = useState(MODELS[0]);
  const [answer, setAnswer] = useState("");
  const [meta, setMeta] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    setAnswer("");
    setMeta("");
    const started = Date.now();
    try {
      const data = await apiFetch<{
        choices: { message: { content: string } }[];
        minch?: { provider?: string };
        usage?: { total_tokens?: number };
      }>("/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey.trim()}` },
        body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }] }),
      });
      setAnswer(data.choices?.[0]?.message?.content ?? "(empty answer)");
      setMeta(
        `${data.minch?.provider ?? "minch"} · ${data.usage?.total_tokens ?? 0} tokens · ${Date.now() - started} ms`,
      );
    } catch (cause) {
      setAnswer(cause instanceof ApiError ? `${cause.code}: ${cause.message}` : "Request failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`${card} mt-6`}>
      <p className={label}>Playground</p>
      <h2 className="text-xl font-semibold">Test your key</h2>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <label className="block">
          <span className={label}>API key</span>
          <input
            className={input}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="minch_live_…"
          />
        </label>
        <label className="block">
          <span className={label}>Model</span>
          <select className={input} value={model} onChange={(event) => setModel(event.target.value)}>
            {MODELS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="mt-3 block">
        <span className={label}>Prompt</span>
        <textarea
          className={`${input} min-h-24`}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
      </label>
      <button className={`${button} mt-3`} onClick={run} disabled={busy || !apiKey.trim()}>
        {busy ? "Calling…" : "Send request"}
      </button>

      {answer ? (
        <div className="mt-4 rounded-xl border border-line bg-elevated p-4">
          <p className="whitespace-pre-wrap text-sm">{answer}</p>
          <p className="mt-2 text-xs text-muted">{meta}</p>
        </div>
      ) : null}
    </section>
  );
}

function Docs() {
  const [tab, setTab] = useState<"curl" | "js" | "python">("curl");
  const [copied, setCopied] = useState(false);

  const snippets = useMemo(
    () => ({
      curl: `curl ${PUBLIC_API_URL} \\
  -H "Authorization: Bearer $MINCH_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "minch-1.0-pro",
    "messages": [
      { "role": "user", "content": "ሰላም! ስለ ኢትዮጵያ ቡና ንገረኝ።" }
    ]
  }'`,
      js: `const response = await fetch("${PUBLIC_API_URL}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MINCH_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    model: "minch-1.0-pro",
    messages: [{ role: "user", content: "Selam! Tell me about Ethiopian coffee." }],
  }),
});

const data = await response.json();
console.log(data.choices[0].message.content);`,
      python: `import os
import requests

response = requests.post(
    "${PUBLIC_API_URL}",
    headers={"Authorization": f"Bearer {os.environ['MINCH_API_KEY']}"},
    json={
        "model": "minch-1.0-pro",
        "messages": [{"role": "user", "content": "Selam! Tell me about Ethiopian coffee."}],
    },
    timeout=60,
)
print(response.json()["choices"][0]["message"]["content"])`,
    }),
    [],
  );

  const active = snippets[tab];

  return (
    <section className={`${card} mt-6`}>
      <p className={label}>Docs</p>
      <h2 className="text-xl font-semibold">OpenAI-compatible API</h2>
      <p className="mt-1 text-sm text-muted">
        Point any OpenAI client at <code className="text-ink">{PUBLIC_API_URL}</code> with your
        <code className="text-ink"> minch_live_</code> key. Four languages, streamed or buffered.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        {(["curl", "js", "python"] as const).map((value) => (
          <button
            key={value}
            onClick={() => setTab(value)}
            className={
              tab === value
                ? "rounded-xl bg-gold px-3 py-1.5 text-sm font-semibold text-obsidian"
                : "rounded-xl border border-line px-3 py-1.5 text-sm text-muted"
            }
          >
            {value === "js" ? "JavaScript" : value === "python" ? "Python" : "curl"}
          </button>
        ))}
        <button
          className={ghost}
          onClick={async () => {
            setCopied(await copyText(active));
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>

      <pre className="mt-3 overflow-x-auto rounded-xl border border-line bg-obsidian p-4 text-xs leading-relaxed">
        {active}
      </pre>

      <div className="mt-4 grid gap-3 text-xs text-muted md:grid-cols-3">
        <div className="rounded-xl border border-line p-3">
          <p className="text-ink">Auth</p>
          <p>Authorization: Bearer minch_live_…</p>
        </div>
        <div className="rounded-xl border border-line p-3">
          <p className="text-ink">Quota</p>
          <p>429 with a quota object when the daily or monthly limit is hit</p>
        </div>
        <div className="rounded-xl border border-line p-3">
          <p className="text-ink">Languages</p>
          <p>am · om · ti · en, auto-detected</p>
        </div>
      </div>
    </section>
  );
}
