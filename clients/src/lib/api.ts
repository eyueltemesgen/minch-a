import type {
  Capability,
  ChatStreamDone,
  ChatStreamMeta,
  Language,
  ModelId,
  Rating,
} from "@/lib/types";

export interface OutgoingMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatRequestPayload {
  messages: OutgoingMessage[];
  sessionId: string;
  conversationId: string;
  model: ModelId;
  language: Language;
  capabilities: Capability[];
  stream: true;
}

export class ChatApiError extends Error {
  readonly code: string;

  constructor(message: string, code = "REQUEST_FAILED") {
    super(message);
    this.name = "ChatApiError";
    this.code = code;
  }
}

export interface StreamHandlers {
  onReady?: (payload: { conversationId: string; messageId: string; language: Language }) => void;
  onMeta?: (payload: ChatStreamMeta) => void;
  onDelta: (text: string) => void;
  onDone?: (payload: ChatStreamDone) => void;
}

interface ErrorPayload {
  error?: { message?: string; code?: string };
}

function handleBlock(block: string, handlers: StreamHandlers): void {
  let event = "message";
  let data = "";

  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (!data) return;

  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return;
  }

  switch (event) {
    case "ready":
      handlers.onReady?.(payload as { conversationId: string; messageId: string; language: Language });
      break;
    case "meta":
      handlers.onMeta?.(payload as ChatStreamMeta);
      break;
    case "delta": {
      const text = (payload as { text?: unknown }).text;
      if (typeof text === "string" && text) handlers.onDelta(text);
      break;
    }
    case "done":
      handlers.onDone?.(payload as ChatStreamDone);
      break;
    case "error": {
      const error = payload as { message?: string; code?: string };
      throw new ChatApiError(error.message ?? "The model provider failed.", error.code ?? "PROVIDER_FAILED");
    }
    default:
      break;
  }
}

export async function streamChat(
  payload: ChatRequestPayload,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ChatApiError("Cannot reach Minch AI. Check your connection and try again.", "NETWORK");
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ErrorPayload | null;
    throw new ChatApiError(
      body?.error?.message ?? `Minch AI returned HTTP ${response.status}.`,
      body?.error?.code ?? "REQUEST_FAILED",
    );
  }

  if (!response.body) {
    throw new ChatApiError("Minch AI returned an empty stream.", "EMPTY_STREAM");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const boundary = /\r?\n\r?\n/;
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let match = boundary.exec(buffer);
      while (match) {
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        handleBlock(block, handlers);
        match = boundary.exec(buffer);
      }
    }
    if (buffer.trim()) handleBlock(buffer, handlers);
  } finally {
    reader.releaseLock();
  }
}

export interface FeedbackPayload {
  conversationId: string;
  messageId?: string;
  sessionId?: string;
  rating: Rating;
  language: Language;
}

export async function sendFeedback(payload: FeedbackPayload): Promise<boolean> {
  try {
    const response = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    });
    return response.ok;
  } catch {
    return false;
  }
}
