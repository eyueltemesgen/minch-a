import type { Metadata } from "next";
import { adminConfigured } from "@/lib/admin-auth";
import { adminToken, secureEquals } from "@/lib/admin-auth";
import { listUnanswered, loadLearnedEntries } from "@/lib/devapi/learned";
import TeachConsole from "./teach-console";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Minch AI — Teach",
  description: "Write answers for questions the knowledge packs could not cover.",
  robots: { index: false, follow: false },
};

const shell: React.CSSProperties = {
  minHeight: "100vh",
  margin: 0,
  padding: "40px 20px",
  background: "#0b1120",
  color: "#e6edf7",
  fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
};

const card: React.CSSProperties = {
  maxWidth: 860,
  margin: "0 auto",
  background: "#111a2e",
  border: "1px solid #1f2a44",
  borderRadius: 16,
  padding: 24,
};

export default async function TeachPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const params = await searchParams;
  const token = (params.token ?? "").trim();

  if (!adminConfigured()) {
    return (
      <main style={shell}>
        <div style={card}>
          <h1 style={{ margin: 0, fontSize: 22 }}>Teach is disabled</h1>
          <p style={{ color: "#9fb0c9", lineHeight: 1.6 }}>
            Set <code>MINCH_ADMIN_TOKEN</code> on this deployment (at least 16 characters) and redeploy.
            The portal writes to R2 and can put words in Minch&apos;s mouth, so it stays closed until
            that token exists.
          </p>
        </div>
      </main>
    );
  }

  if (!token || !secureEquals(token, adminToken())) {
    return (
      <main style={shell}>
        <div style={card}>
          <h1 style={{ margin: 0, fontSize: 22 }}>Teach · admin sign-in</h1>
          <p style={{ color: "#9fb0c9", lineHeight: 1.6 }}>
            Open this page with your admin token: <code>/teach?token=…</code>. The token is the same
            <code> MINCH_ADMIN_TOKEN</code> used by the publishing endpoints.
          </p>
          <form method="get" style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <input
              name="token"
              type="password"
              placeholder="MINCH_ADMIN_TOKEN"
              autoComplete="off"
              style={{
                flex: 1,
                padding: "10px 12px",
                borderRadius: 10,
                border: "1px solid #263453",
                background: "#0b1120",
                color: "#e6edf7",
              }}
            />
            <button
              type="submit"
              style={{
                padding: "10px 16px",
                borderRadius: 10,
                border: "1px solid #2f6fed",
                background: "#2f6fed",
                color: "white",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Open
            </button>
          </form>
        </div>
      </main>
    );
  }

  const [queue, learned] = await Promise.all([listUnanswered(100), loadLearnedEntries()]);

  return (
    <main style={shell}>
      <div style={card}>
        <header style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 22 }}>Teach Minch</h1>
            <p style={{ margin: "6px 0 0", color: "#9fb0c9" }}>
              {queue.length} unanswered question{queue.length === 1 ? "" : "s"} ·{" "}
              {learned.length} taught answer{learned.length === 1 ? "" : "s"} live
            </p>
          </div>
          <a href="/api/health" style={{ color: "#7fb0ff", fontSize: 14 }}>
            health
          </a>
        </header>
        <TeachConsole token={token} queue={queue} />
      </div>
    </main>
  );
}
