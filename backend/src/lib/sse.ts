export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const;

export function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * OpenAI-compatible frame: a bare `data:` line with no `event:` name.
 * The SDK clients parse `data:` lines directly and ignore extra event fields,
 * but strict SSE parsers (and some proxies) reject the unnamed-event form.
 */
export function sseData(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

export const SSE_DONE = "data: [DONE]\n\n";

export function sseComment(text: string): string {
  return `: ${text}\n\n`;
}
