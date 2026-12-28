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
/** Transient failures before the first token are retried; a started stream never is. */
const STREAM_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 700;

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
  offline: boolean;
  send: (options: SendOptions) => Promise<void>;
  stop: () => void;
  newChat: () => void;
  selectConversation: (id: string) => void;
  deleteConversation: (id: string) => void;
  clearAll: () => void;
  rate: (message: ChatMessage, rating: Rating) => Promise<void>;
  clearError: () => void;
  retry: (errorPrefix: string) => void;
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
  const [offline, setOffline] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef<string>("");

  useEffect(() => {
    const update = () => setOffline(typeof navigator !== "undefined" && navigator.onLine === false);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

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
        // A cold lambda or a tunnel hiccup can drop the request before the first
        // byte. Retrying then is free; retrying mid-answer would duplicate text.
        let received = false;
        let failure: unknown = null;
        for (let attempt = 1; attempt <= STREAM_ATTEMPTS; attempt += 1) {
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
            onDelta: (chunk) => {
              received = true;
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
              );
            },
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
            failure = null;
            break;
          } catch (caught) {
            failure = caught;
            const transient = !(caught instanceof ChatApiError) || /\b5\d\d\b/.test(caught.message);
            if (controller.signal.aborted || received || !transient || attempt === STREAM_ATTEMPTS) {
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS * attempt));
          }
        }
        if (failure) {
          throw failure;
        }

        if (!finished && !controller.signal.aborted) {
          patchMessage(conversationId, assistantId, { pending: false, stopped: true });
        }
      } catch (caught) {
        if (controller.signal.aborted) {
          patchMessage(conversationId, assistantId, { pending: false, stopped: true });
        } else {
          const message =
            typeof navigator !== "undefined" && navigator.onLine === false
              ? "You are offline. Minch will answer as soon as the connection returns."
              : caught instanceof ChatApiError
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

  /**
   * Regenerates the failed answer in place. Re-sending the question instead would
   * append a second copy of it, so the retry keeps the conversation as it is and
   * only replaces the assistant message that failed.
   */
  const retry = useCallback(
    async (errorPrefix: string) => {
      const conversation = activeConversation;
      if (!conversation || isStreaming) return;
      const messages = conversation.messages;
      const failed = messages[messages.length - 1];
      const lastUser = messages[messages.length - 2];
      if (!failed || failed.role !== "assistant" || !failed.error) return;
      if (!lastUser || lastUser.role !== "user") return;

      const history: OutgoingMessage[] = messages
        .slice(0, -1)
        .filter(
          (message) =>
            message.role === "user" ||
            (message.role === "assistant" && !message.error && !message.pending && message.content.trim().length > 0),
        )
        .slice(-MAX_HISTORY_MESSAGES)
        .map((message) => ({
          role: message.role,
          content: message.context ? `${message.content}\n\n${message.context}` : message.content,
        }));

      setError(null);
      patchMessage(conversation.id, failed.id, { content: "", error: false, pending: true });

      const controller = new AbortController();
      abortRef.current = controller;
      setIsStreaming(true);
      try {
        await streamChat(
          {
            messages: history,
            sessionId: sessionIdRef.current || getSessionId(),
            conversationId: conversation.id,
            model: conversation.model,
            language: conversation.language,
            capabilities: [],
            stream: true,
          },
          {
            onReady: (ready) => patchMessage(conversation.id, failed.id, { serverId: ready.messageId }),
            onMeta: (meta) =>
              patchMessage(conversation.id, failed.id, {
                provider: meta.providerLabel ?? meta.provider,
                model: meta.model,
              }),
            onDelta: (chunk) =>
              setConversations((previous) =>
                previous.map((item) =>
                  item.id !== conversation.id
                    ? item
                    : {
                        ...item,
                        messages: item.messages.map((message) =>
                          message.id === failed.id ? { ...message, content: message.content + chunk } : message,
                        ),
                      },
                ),
              ),
            onDone: (done) =>
              patchMessage(conversation.id, failed.id, {
                pending: false,
                serverId: done.messageId,
                provider: done.provider,
                model: done.model,
                persisted: done.persisted,
              }),
          },
          controller.signal,
        );
        patchMessage(conversation.id, failed.id, { pending: false });
      } catch (caught) {
        const message =
          typeof navigator !== "undefined" && navigator.onLine === false
            ? "You are offline. Minch will answer as soon as the connection returns."
            : caught instanceof ChatApiError
              ? caught.message
              : "Cannot reach Minch AI. Check your connection and try again.";
        setError(message);
        patchMessage(conversation.id, failed.id, { pending: false, error: true, content: `${errorPrefix} ${message}` });
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
      }
    },
    [activeConversation, isStreaming, patchMessage],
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
    retry,
    offline,
  };
}
