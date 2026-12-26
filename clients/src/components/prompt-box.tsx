"use client";

import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "@/components/icon";
import { CAPABILITY_ORDER, type Dictionary } from "@/lib/i18n";
import { uid } from "@/lib/storage";
import type { AttachmentInput } from "@/lib/use-chat";
import type { Capability, Language } from "@/lib/types";

const MAX_ATTACHMENTS = 2;
const MAX_ATTACHMENT_BYTES = 48 * 1024;

const CAPABILITY_ICONS: Record<Capability, IconName> = {
  "deep-research": "search",
  "live-search": "globe",
  canvas: "canvas",
  "ethiopic-translation": "translate",
};

const SPEECH_LANG: Record<Exclude<Language, "auto">, string> = {
  am: "am-ET",
  om: "om-ET",
  ti: "ti-ET",
  en: "en-US",
};

interface SpeechAlternative {
  transcript: string;
}

interface SpeechResult {
  readonly length: number;
  readonly [index: number]: SpeechAlternative | undefined;
}

interface SpeechResultList {
  readonly length: number;
  readonly [index: number]: SpeechResult | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechResultList;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
}

type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

interface AttachmentDraft extends AttachmentInput {
  id: string;
}

export interface PromptBoxProps {
  dict: Dictionary;
  language: Language;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (payload: { text: string; attachments: AttachmentInput[] }) => void;
  isStreaming: boolean;
  onStop: () => void;
  capabilities: Capability[];
  onToggleCapability: (capability: Capability) => void;
}

export function PromptBox({
  dict,
  language,
  value,
  onChange,
  onSubmit,
  isStreaming,
  onStop,
  capabilities,
  onToggleCapability,
}: PromptBoxProps) {
  const [attachments, setAttachments] = useState<AttachmentDraft[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [value]);

  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(null), 4000);
    return () => clearTimeout(timer);
  }, [hint]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const canSend = !isStreaming && (value.trim().length > 0 || attachments.length > 0);

  const submit = () => {
    if (!canSend) return;
    onSubmit({
      text: value.trim() || "Please summarise the attached file.",
      attachments: attachments.map(({ name, size, context }) => ({ name, size, context })),
    });
    onChange("");
    setAttachments([]);
    setHint(null);
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next = [...attachments];

    for (const file of Array.from(files)) {
      if (next.length >= MAX_ATTACHMENTS) {
        setHint(dict.attachLimit);
        break;
      }
      const looksText = /\.(txt|md|markdown)$/i.test(file.name) || file.type.startsWith("text/");
      if (!looksText) {
        setHint(dict.attachUnsupported);
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setHint(dict.attachTooBig);
        continue;
      }
      try {
        const context = await file.text();
        next.push({ id: uid(), name: file.name, size: file.size, context });
      } catch {
        setHint(dict.attachUnsupported);
      }
    }

    setAttachments(next);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const removeAttachment = (id: string) => {
    setAttachments((current) => current.filter((attachment) => attachment.id !== id));
  };

  const toggleMic = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const speechWindow = window as SpeechWindow;
    const SpeechRecognitionCtor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!SpeechRecognitionCtor) {
      setHint(dict.micUnsupported);
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.lang = language === "auto" ? navigator.language || "en-US" : SPEECH_LANG[language];
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      let transcript = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const alternative = result?.[0];
        if (alternative?.transcript) transcript += alternative.transcript;
      }
      if (transcript.trim()) {
        onChange(value ? `${value} ${transcript.trim()}` : transcript.trim());
      }
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;

    try {
      recognition.start();
      setListening(true);
    } catch {
      setHint(dict.micUnsupported);
    }
  };

  return (
    <div className="w-full">
      <div className="prompt-shell px-4 pb-3 pt-4 sm:px-5">
        {attachments.length > 0 && (
          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {attachments.map((attachment) => (
              <span
                key={attachment.id}
                className="flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] text-muted"
              >
                <Icon name="paperclip" size={12} className="shrink-0 text-gold" />
                <span className="max-w-[160px] truncate">{attachment.name}</span>
                <button
                  type="button"
                  onClick={() => removeAttachment(attachment.id)}
                  aria-label={`${dict.close} ${attachment.name}`}
                  className="rounded-full p-0.5 transition hover:text-ink"
                >
                  <Icon name="close" size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
          rows={1}
          maxLength={16_000}
          placeholder={dict.placeholder}
          aria-label={dict.placeholder}
          className="block max-h-[200px] min-h-[28px] w-full resize-none bg-transparent text-[15px] leading-7 text-ink outline-none placeholder:text-muted/70"
        />

        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-0.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.markdown,text/plain,text/markdown"
              multiple
              className="hidden"
              onChange={(event) => void handleFiles(event.target.files)}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label={dict.attach}
              title={dict.attach}
              className="icon-button"
            >
              <Icon name="plus" size={19} />
            </button>
            <button
              type="button"
              onClick={toggleMic}
              aria-label={dict.mic}
              aria-pressed={listening}
              title={dict.mic}
              className={`icon-button ${listening ? "animate-pulse text-gold" : ""}`}
            >
              <Icon name="mic" size={18} />
            </button>
          </div>

          <button
            type="button"
            onClick={isStreaming ? onStop : submit}
            disabled={!isStreaming && !canSend}
            aria-label={isStreaming ? dict.stop : dict.send}
            title={isStreaming ? dict.stop : dict.send}
            className={`flex h-10 w-10 items-center justify-center rounded-full transition ${
              isStreaming
                ? "bg-ink text-obsidian hover:bg-white"
                : canSend
                  ? "bg-gradient-to-br from-gold to-emerald text-obsidian shadow-[0_0_24px_-6px_rgba(245,158,11,0.75)] hover:brightness-110"
                  : "border border-line bg-surface text-muted/50"
            }`}
          >
            <Icon name={isStreaming ? "stop" : "send"} size={18} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
        {CAPABILITY_ORDER.map((capability) => {
          const active = capabilities.includes(capability);
          return (
            <button
              key={capability}
              type="button"
              data-active={active}
              aria-pressed={active}
              onClick={() => onToggleCapability(capability)}
              className="chip"
            >
              <Icon name={CAPABILITY_ICONS[capability]} size={13} />
              {dict.capabilities[capability]}
            </button>
          );
        })}
      </div>

      <div aria-live="polite" className="min-h-[18px]">
        {hint && <p className="mt-1.5 text-center text-[11px] text-gold/85">{hint}</p>}
      </div>
    </div>
  );
}
