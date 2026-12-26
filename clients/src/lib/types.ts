export type Language = "auto" | "am" | "om" | "ti" | "en";

export type ModelId = "minch-1.0-pro" | "minch-1.0-flash" | "minch-1.0-voice";

export type Capability = "deep-research" | "live-search" | "canvas" | "ethiopic-translation";

export type MessageRole = "user" | "assistant";

export type Rating = "up" | "down";

export interface AttachmentMeta {
  name: string;
  size: number;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  createdAt: number;
  /** Server-side message id, required for feedback. */
  serverId?: string;
  provider?: string;
  model?: string;
  feedback?: Rating;
  pending?: boolean;
  error?: boolean;
  stopped?: boolean;
  persisted?: boolean;
  attachments?: AttachmentMeta[];
  /** Extra context (attachment text) sent to the model but not shown in the bubble. */
  context?: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  language: Language;
  model: ModelId;
  messages: ChatMessage[];
}

export interface ChatStreamMeta {
  provider: string;
  providerLabel?: string;
  model: string;
}

export interface ChatStreamDone {
  conversationId: string;
  messageId: string;
  provider: string;
  model: string;
  latencyMs: number;
  persisted: boolean;
}
