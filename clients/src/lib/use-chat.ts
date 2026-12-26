"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatApiError, sendFeedback, streamChat, type OutgoingMessage } from "@/lib/api";
import {
  STORAGE_KEYS,
  getSessionId,
  readJson,
  removeKey,
  uid,
  writeJson,
} from "@/lib/storage";
import type {
  Capability,
  ChatMessage,
  Conversation,
  Language,
  ModelId,
  Rating,
} from "@/lib/types";

const MAX_STORED_CONVERSATIONS = 40;
const MAX_HISTORY_MESSAGES = 20;

export interface AttachmentInput {
  name: string;
  size: number;
  context: string;
}

export interface SendOptions {
  text: string;
  language: Language;
  model: ModelId;
  capabilities: Capability[];
  attachments?: AttachmentInput[];
  errorPrefix: string;
}

export interface UseChat {
  conversations: Conversation[];
  activeConversation: Conversation | null;
  activeId: string | null;
  hydrated: boolean;
  isStreaming: boolean;
  error: string | null;
  send: (options: SendOptions) => Promise<void>;
  stop: () => void;
  newChat: () => void;
  selectConversation: (id: string) => void;
  deleteConversation: (id: string) => void;
  clearAll: () => void;
  rate: (message: ChatMessage, rating: Rating) => Promise<void>;
  clearError: () => void;
}

function titleFor(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "New chat";
  return clean.length > 56 ? `${clean.slice(0, 55).trimEnd()}…` : clean;
}

function isConversation(value: unknown): value is Conversation {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<Conversation>;
  return typeof candidate.id === "string" && Array.isArray(candidate.messages);
}

export function useChat(): UseChat {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef<string>("");

  useEffect(() => {
    const stored = readJson<unknown>(STORAGE_KEYS.conversations, []);
    if (Array.isArray(stored)) {
      setConversations(stored.filter(isConversation).slice(0, MAX_STORED_CONVERSATIONS));
    }
    sessionIdRef.current = getSessionId();
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const timer = setTimeout(() => {
      writeJson(STORAGE_KEYS.conversations, conversations.slice(0, MAX_STORED_CONVERSATIONS));
    }, 250);
    return () => clearTimeout(timer);
  }, [conversations, hydrated]);

  const activeConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === activeId) ?? null,
    [conversations, activeId],
  );

  const patchMessage = useCallback(
    (conversationId: string, messageId: string, patch: Partial<ChatMessage>) => {
      setConversations((previous) =>
        previous.map((conversation) =>
          conversation.id !== conversationId
            ? conversation
            : {
                ...conversation,
                updatedAt: Date.now(),
                messages: conversation.messages.map((message) =>
                  message.id === messageId ? { ...message, ...patch } : message,
                ),
              },
        ),
      );
    },
    [],
  );

  const send = useCallback(
    async ({ text, language, model, capabilities, attachments = [], errorPrefix }: SendOptions) => {
      const trimmed = text.trim();
      if (!trimmed || isStreaming) return;

      setError(null);
      const existing = activeId
        ? conversations.find((conversation) => conversation.id === activeId) ?? null
        : null;
      const conversationId = existing?.id ?? uid();
      const assistantId = uid();
      const now = Date.now();

      const context = attachments
        .map((attachment) => `Attached file: ${attachment.name}\n\n${attachment.context}`)
        .join("\n\n");

      const userMessage: ChatMessage = {
        id: uid(),
        role: "user",
        content: trimmed,
        createdAt: now,
        attachments: attachments.map(({ name, size }) => ({ name, size })),
        context: context || undefined,
      };
      const assistantMessage: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        createdAt: now + 1,
        pending: true,
      };

      if (existing) {
        setConversations((previous) =>
          previous.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  updatedAt: now,
                  language,
                  model,
                  messages: [...conversation.messages, userMessage, assistantMessage],
                }
              : conversation,
          ),
        );
      } else {
        const conversation: Conversation = {
          id: conversationId,
          title: titleFor(trimmed),
          createdAt: now,
          updatedAt: now,
          language,
          model,
          messages: [userMessage, assistantMessage],
        };
        setConversations((previous) => [conversation, ...previous]);
      }
      setActiveId(conversationId);

      const history: OutgoingMessage[] = [...(existing?.messages ?? []), userMessage]
        .filter(
          (message) =>
            message.role === "user" ||
            (message.role === "assistant" &&
              !message.error &&
              !message.pending &&
              message.content.trim().length > 0),
        )
        .slice(-MAX_HISTORY_MESSAGES)
        .map((message) => ({
          role: message.role,
          content: message.context ? `${message.content}\n\n${message.context}` : message.content,
        }));

      const controller = new AbortController();
      abortRef.current = controller;
      setIsStreaming(true);
      let finished = false;

      try {
        await streamChat(
          {
            messages: history,
            sessionId: sessionIdRef.current || getSessionId(),
            conversationId,
            model,
            language,
            capabilities,
            stream: true,
          },
          {
            onReady: (ready) => patchMessage(conversationId, assistantId, { serverId: ready.messageId }),
            onMeta: (meta) =>
              patchMessage(conversationId, assistantId, {
                provider: meta.providerLabel ?? meta.provider,
                model: meta.model,
              }),
            onDelta: (chunk) =>
              setConversations((previous) =>
                previous.map((conversation) =>
                  conversation.id !== conversationId
                    ? conversation
                    : {
                        ...conversation,
                        messages: conversation.messages.map((message) =>
                          message.id === assistantId
                            ? { ...message, content: message.content + chunk }
                            : message,
                        ),
                      },
                ),
              ),
            onDone: (done) => {
              finished = true;
              patchMessage(conversationId, assistantId, {
                pending: false,
                serverId: done.messageId,
                provider: done.provider,
                model: done.model,
                persisted: done.persisted,
              });
            },
          },
          controller.signal,
        );

        if (!finished && !controller.signal.aborted) {
          patchMessage(conversationId, assistantId, { pending: false, stopped: true });
        }
      } catch (caught) {
        if (controller.signal.aborted) {
          patchMessage(conversationId, assistantId, { pending: false, stopped: true });
        } else {
          const message =
            caught instanceof ChatApiError
              ? caught.message
              : "Cannot reach Minch AI. Check your connection and try again.";
          setError(message);
          setConversations((previous) =>
            previous.map((conversation) =>
              conversation.id !== conversationId
                ? conversation
                : {
                    ...conversation,
                    messages: conversation.messages.map((item) => {
                      if (item.id !== assistantId) return item;
                      const prefix = item.content.trim() ? `${item.content.trim()}\n\n— ` : `${errorPrefix} `;
                      return { ...item, pending: false, error: true, content: `${prefix}${message}` };
                    }),
                  },
            ),
          );
        }
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
      }
    },
    [activeId, conversations, isStreaming, patchMessage],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
    setIsStreaming(false);
  }, []);

  const newChat = useCallback(() => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setActiveId(null);
    setError(null);
  }, []);

  const selectConversation = useCallback(
    (id: string) => {
      abortRef.current?.abort();
      setIsStreaming(false);
      setActiveId(id);
      setError(null);
    },
    [],
  );

  const deleteConversation = useCallback(
    (id: string) => {
      if (id === activeId) {
        abortRef.current?.abort();
        setIsStreaming(false);
        setActiveId(null);
      }
      setConversations((previous) => previous.filter((conversation) => conversation.id !== id));
    },
    [activeId],
  );

  const clearAll = useCallback(() => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setActiveId(null);
    setConversations([]);
    removeKey(STORAGE_KEYS.conversations);
  }, []);

  const rate = useCallback(
    async (message: ChatMessage, rating: Rating) => {
      if (!activeConversation) return;
      setConversations((previous) =>
        previous.map((conversation) =>
          conversation.id !== activeConversation.id
            ? conversation
            : {
                ...conversation,
                messages: conversation.messages.map((item) =>
                  item.id === message.id ? { ...item, feedback: rating } : item,
                ),
              },
        ),
      );

      await sendFeedback({
        conversationId: activeConversation.id,
        messageId: message.serverId,
        sessionId: sessionIdRef.current || undefined,
        rating,
        language: activeConversation.language,
      });
    },
    [activeConversation],
  );

  const clearError = useCallback(() => setError(null), []);

  return {
    conversations,
    activeConversation,
    activeId,
    hydrated,
    isStreaming,
    error,
    send,
    stop,
    newChat,
    selectConversation,
    deleteConversation,
    clearAll,
    rate,
    clearError,
  };
}
