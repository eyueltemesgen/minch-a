"use client";

import { useMemo, useState } from "react";
import type { UnansweredItem } from "@/lib/devapi/learned";

interface Props {
  token: string;
  queue: UnansweredItem[];
}

interface PublishState {
  status: "idle" | "saving" | "done" | "error";
  message?: string;
}

const LANGUAGE_LABELS: Record<string, string> = {
  am: "አማርኛ",
  om: "Afaan Oromoo",
  ti: "ትግርኛ",
  en: "English",
  auto: "Auto",
};

const field: React.CSSProperties = {
  width: "100%",
  padding: "10px 12px",
  borderRadius: 10,
  border: "1px solid #263453",
  background: "#0b1120",
  color: "#e6edf7",
  fontFamily: "inherit",
  fontSize: 14,
};

const button = (primary: boolean): React.CSSProperties => ({
  padding: "10px 16px",
  borderRadius: 10,
  border: primary ? "1px solid #2f6fed" : "1px solid #263453",
  background: primary ? "#2f6fed" : "transparent",
  color: primary ? "white" : "#c7d4e8",
  fontWeight: 600,
  cursor: "pointer",
});

function TeachRow({ item, token }: { item: UnansweredItem; token: string }) {
  const [answer, setAnswer] = useState("");
  const [title, setTitle] = useState("");
  const [state, setState] = useState<PublishState>({ status: "idle" });
  const [gone, setGone] = useState(false);

  if (gone) {
    return (
      <li style={{ padding: 16, border: "1px solid #1f2a44", borderRadius: 12, color: "#5eead4" }}>
        Published · {state.message}
      </li>
    );
  }

  const publish = async () => {
    setState({ status: "saving" });
    try {
      const response = await fetch("/api/teach", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          question: item.question,
          answer,
          title: title || undefined,
          language: item.language,
          questionId: item.id,
        }),
      });
      const body = (await response.json()) as { id?: string; error?: { message?: string } };
      if (!response.ok) {
        setState({ status: "error", message: body.error?.message ?? `HTTP ${response.status}` });
        return;
      }
      setState({ status: "done", message: body.id ?? "stored" });
      setGone(true);
    } catch (error) {
      setState({ status: "error", message: error instanceof Error ? error.message : "Network error" });
    }
  };

  return (
    <li style={{ padding: 16, border: "1px solid #1f2a44", borderRadius: 12, listStyle: "none" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
        <span
          style={{
            fontSize: 11,
            textTransform: "uppercase",
            letterSpacing: 0.6,
            color: "#8ea6c8",
            border: "1px solid #263453",
            borderRadius: 999,
            padding: "2px 8px",
          }}
        >
          {LANGUAGE_LABELS[item.language] ?? item.language}
        </span>
        <span style={{ color: "#64748b", fontSize: 12 }}>{item.ts.slice(0, 16).replace("T", " ")}</span>
      </div>
      <p style={{ margin: "0 0 12px", fontSize: 16, lineHeight: 1.5 }}>{item.question}</p>
      {item.suggestions.length > 0 && (
        <p style={{ margin: "0 0 12px", color: "#8ea6c8", fontSize: 13 }}>
          Suggested: {item.suggestions.map((suggestion) => suggestion.title).join(" · ")}
        </p>
      )}
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Title (optional — defaults to the question)"
        style={{ ...field, marginBottom: 8 }}
      />
      <textarea
        value={answer}
        onChange={(event) => setAnswer(event.target.value)}
        placeholder="Write the answer. Be specific, cite numbers where you can."
        rows={5}
        style={{ ...field, marginBottom: 8, resize: "vertical" }}
      />
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button
          type="button"
          onClick={publish}
          disabled={state.status === "saving" || answer.trim().length < 20}
          style={{ ...button(true), opacity: answer.trim().length < 20 ? 0.5 : 1 }}
        >
          {state.status === "saving" ? "Publishing…" : "Write Answer & Publish"}
        </button>
        {state.status === "error" && <span style={{ color: "#fca5a5", fontSize: 13 }}>{state.message}</span>}
      </div>
    </li>
  );
}

export default function TeachConsole({ token, queue }: Props) {
  const [freeQuestion, setFreeQuestion] = useState("");
  const [freeAnswer, setFreeAnswer] = useState("");
  const [freeLanguage, setFreeLanguage] = useState("en");
  const [freeState, setFreeState] = useState<PublishState>({ status: "idle" });

  const empty = useMemo(() => queue.length === 0, [queue.length]);

  const publishFree = async () => {
    setFreeState({ status: "saving" });
    try {
      const response = await fetch("/api/teach", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ question: freeQuestion, answer: freeAnswer, language: freeLanguage }),
      });
      const body = (await response.json()) as { id?: string; error?: { message?: string } };
      if (!response.ok) {
        setFreeState({ status: "error", message: body.error?.message ?? `HTTP ${response.status}` });
        return;
      }
      setFreeState({ status: "done", message: `live as ${body.id}` });
      setFreeQuestion("");
      setFreeAnswer("");
    } catch (error) {
      setFreeState({ status: "error", message: error instanceof Error ? error.message : "Network error" });
    }
  };

  return (
    <div style={{ marginTop: 24 }}>
      {empty ? (
        <p style={{ color: "#5eead4" }}>Nothing in the queue — every recent question was answerable.</p>
      ) : (
        <ul style={{ padding: 0, margin: 0, display: "grid", gap: 12 }}>
          {queue.map((item) => (
            <TeachRow key={item.key} item={item} token={token} />
          ))}
        </ul>
      )}

      <section style={{ marginTop: 32, borderTop: "1px solid #1f2a44", paddingTop: 24 }}>
        <h2 style={{ fontSize: 18, margin: "0 0 12px" }}>Teach something new</h2>
        <p style={{ color: "#9fb0c9", margin: "0 0 12px", fontSize: 14 }}>
          No queue entry needed: write the question exactly as people ask it, in any of the four
          languages.
        </p>
        <input
          value={freeQuestion}
          onChange={(event) => setFreeQuestion(event.target.value)}
          placeholder="Question"
          style={{ ...field, marginBottom: 8 }}
        />
        <textarea
          value={freeAnswer}
          onChange={(event) => setFreeAnswer(event.target.value)}
          placeholder="Answer"
          rows={4}
          style={{ ...field, marginBottom: 8, resize: "vertical" }}
        />
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <select
            value={freeLanguage}
            onChange={(event) => setFreeLanguage(event.target.value)}
            style={{ ...field, width: 180 }}
          >
            <option value="en">English</option>
            <option value="am">አማርኛ</option>
            <option value="om">Afaan Oromoo</option>
            <option value="ti">ትግርኛ</option>
          </select>
          <button
            type="button"
            onClick={publishFree}
            disabled={freeState.status === "saving" || freeAnswer.trim().length < 20 || freeQuestion.trim().length < 4}
            style={button(true)}
          >
            {freeState.status === "saving" ? "Publishing…" : "Publish"}
          </button>
          {freeState.status === "done" && <span style={{ color: "#5eead4", fontSize: 13 }}>{freeState.message}</span>}
          {freeState.status === "error" && <span style={{ color: "#fca5a5", fontSize: 13 }}>{freeState.message}</span>}
        </div>
      </section>
    </div>
  );
}
