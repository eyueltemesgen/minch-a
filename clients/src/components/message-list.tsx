"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import { Markdown } from "@/components/markdown";
import type { Dictionary } from "@/lib/i18n";
import type { ChatMessage, Conversation, Rating } from "@/lib/types";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function FeedbackThanks({ dict }: { dict: Dictionary }) {
  return <span className="animate-fade text-[11px] text-emerald/90">{dict.feedbackThanks}</span>;
}

function MessageActions({
  message,
  dict,
  onRate,
}: {
  message: ChatMessage;
  dict: Dictionary;
  onRate: (message: ChatMessage, rating: Rating) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [thanks, setThanks] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!thanks) return;
    const timer = setTimeout(() => setThanks(false), 3500);
    return () => clearTimeout(timer);
  }, [thanks]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const rate = (rating: Rating) => {
    onRate(message, rating);
    setThanks(true);
  };

  return (
    <div className="mt-2 flex min-h-8 items-center gap-0.5 text-muted">
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={dict.copy}
        title={copied ? dict.copied : dict.copy}
        className="icon-button h-8 w-8"
      >
        <Icon name={copied ? "check" : "copy"} size={15} className={copied ? "text-emerald" : ""} />
      </button>
      <button
        type="button"
        onClick={() => rate("up")}
        aria-label={dict.goodResponse}
        aria-pressed={message.feedback === "up"}
        title={dict.goodResponse}
        className={`icon-button h-8 w-8 ${message.feedback === "up" ? "text-emerald" : ""}`}
      >
        <Icon name="thumbs-up" size={15} />
      </button>
      <button
        type="button"
        onClick={() => rate("down")}
        aria-label={dict.badResponse}
        aria-pressed={message.feedback === "down"}
        title={dict.badResponse}
        className={`icon-button h-8 w-8 ${message.feedback === "down" ? "text-red-400" : ""}`}
      >
        <Icon name="thumbs-down" size={15} />
      </button>
      {thanks && <FeedbackThanks dict={dict} />}
    </div>
  );
}

function TypingIndicator({ dict }: { dict: Dictionary }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted">
      <span className="flex items-center gap-1" aria-hidden="true">
        {[0, 1, 2].map((index) => (
          <span
            key={index}
            className="animate-pulse-dot h-1.5 w-1.5 rounded-full bg-gold"
            style={{ animationDelay: `${index * 140}ms` }}
          />
        ))}
      </span>
      <span>{dict.thinking}</span>
    </div>
  );
}

function UserMessage({ message }: { message: ChatMessage }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[88%] rounded-2xl rounded-br-md border border-line bg-surface/90 px-4 py-2.5 sm:max-w-[80%]">
        <p className="whitespace-pre-wrap break-words text-[15px] leading-7 text-ink">{message.content}</p>
        {message.attachments && message.attachments.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {message.attachments.map((attachment) => (
              <span
                key={`${message.id}-${attachment.name}`}
                className="inline-flex items-center gap-1 rounded-full border border-line bg-obsidian/60 px-2 py-0.5 text-[10px] text-muted"
              >
                <Icon name="paperclip" size={10} className="text-gold" />
                {attachment.name}
                <span className="text-muted/60">{formatBytes(attachment.size)}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function AssistantMessage({
  message,
  dict,
  onRate,
}: {
  message: ChatMessage;
  dict: Dictionary;
  onRate: (message: ChatMessage, rating: Rating) => void;
}) {
  const showTyping = message.pending && !message.content;

  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-gold/25 to-emerald/20 ring-1 ring-line">
        <Logo size={18} />
      </span>

      <div className="min-w-0 flex-1">
        <div className="mb-1 flex min-w-0 items-center gap-2 text-[11px]">
          <span className="font-medium text-ink/90">{dict.assistant}</span>
          {message.model && <span className="truncate text-muted/60">{message.model}</span>}
          {message.pending && !showTyping && (
            <span className="animate-pulse-dot h-1 w-1 rounded-full bg-gold" aria-hidden="true" />
          )}
        </div>

        {showTyping ? (
          <TypingIndicator dict={dict} />
        ) : message.error ? (
          <div className="whitespace-pre-wrap break-words text-[14px] leading-7 text-red-200/90">
            {message.content}
          </div>
        ) : (
          <div className="message-prose">
            <Markdown text={message.content} labels={{ copy: dict.copy, copied: dict.copied }} />
            {message.pending && (
              <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-[1px] bg-gold align-text-bottom" />
            )}
          </div>
        )}

        {message.stopped && !message.pending && (
          <p className="mt-1 text-[11px] text-muted">{dict.stopped}</p>
        )}

        {!message.pending && !message.error && message.content.trim().length > 0 && (
          <MessageActions message={message} dict={dict} onRate={onRate} />
        )}
      </div>
    </div>
  );
}

export function MessageList({
  dict,
  conversation,
  onRate,
}: {
  dict: Dictionary;
  conversation: Conversation;
  onRate: (message: ChatMessage, rating: Rating) => void;
}) {
  return (
    <div className="animate-fade mx-auto w-full max-w-3xl space-y-7 px-4 py-6 sm:px-6 sm:py-8">
      {conversation.messages.map((message) =>
        message.role === "user" ? (
          <UserMessage key={message.id} message={message} />
        ) : (
          <AssistantMessage key={message.id} message={message} dict={dict} onRate={onRate} />
        ),
      )}
    </div>
  );
}
