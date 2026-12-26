export const dynamic = "force-dynamic";

const endpoints = [
  { method: "POST", path: "/api/chat", note: "streaming chat (SSE) with provider fallback" },
  { method: "POST", path: "/api/feedback", note: "thumbs up/down training signal" },
  { method: "POST", path: "/api/telegram", note: "Telegram webhook (secret-token protected)" },
  { method: "GET", path: "/api/health", note: "provider, database and RAG status" },
];

export default function Page() {
  return (
    <main>
      <h1>Minch AI — Backend</h1>
      <p>
        ምንጭ AI · The Gemini of Ethiopia. This service routes chat requests to a self-hosted
        vLLM/Ollama endpoint with a hosted OpenAI-compatible fallback.
      </p>
      <ul>
        {endpoints.map((endpoint) => (
          <li key={endpoint.path}>
            <code>
              {endpoint.method} {endpoint.path}
            </code>{" "}
            — {endpoint.note}
          </li>
        ))}
      </ul>
      <p>
        The chat UI lives in the <code>clients/</code> workspace and talks to this API through
        same-origin rewrites.
      </p>
    </main>
  );
}
