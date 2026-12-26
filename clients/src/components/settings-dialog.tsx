"use client";

import { useEffect, useRef } from "react";
import { Icon } from "@/components/icon";
import { LANGUAGE_OPTIONS, MODEL_OPTIONS, type Dictionary } from "@/lib/i18n";
import type { Language, ModelId } from "@/lib/types";

export interface SettingsDialogProps {
  open: boolean;
  dict: Dictionary;
  sessionId: string;
  language: Language;
  model: ModelId;
  onClose: () => void;
  onClearAll: () => void;
}

export function SettingsDialog({
  open,
  dict,
  sessionId,
  language,
  model,
  onClose,
  onClearAll,
}: SettingsDialogProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const languageLabel = LANGUAGE_OPTIONS.find((option) => option.id === language)?.label ?? "Auto";
  const modelLabel = MODEL_OPTIONS.find((option) => option.id === model)?.label ?? "Minch 1.0";

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);

  if (!open) return null;

  const clear = () => {
    if (window.confirm(dict.clearHistoryConfirm)) {
      onClearAll();
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center">
      <button
        type="button"
        onClick={onClose}
        aria-label={dict.close}
        tabIndex={-1}
        className="animate-fade absolute inset-0 cursor-default bg-black/65 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="minch-settings-title"
        className="animate-rise safe-bottom relative w-full max-w-md rounded-t-3xl border border-line bg-elevated p-5 shadow-2xl sm:rounded-3xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id="minch-settings-title" className="text-sm font-semibold text-ink">
            {dict.settingsTitle}
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={dict.close}
            className="icon-button"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <dl className="space-y-2.5 text-[12px]">
          <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-surface/70 px-3 py-2">
            <dt className="text-muted">{dict.modelSection}</dt>
            <dd className="truncate font-medium text-ink">{modelLabel}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-surface/70 px-3 py-2">
            <dt className="text-muted">{dict.languageSection}</dt>
            <dd className="truncate font-medium text-ink">{languageLabel}</dd>
          </div>
          <div className="rounded-xl border border-line bg-surface/70 px-3 py-2">
            <dt className="text-muted">{dict.sessionLabel}</dt>
            <dd className="mt-1 truncate font-mono text-[10px] text-ink/80" title={sessionId}>
              {sessionId || "—"}
            </dd>
          </div>
        </dl>

        <p className="mt-4 text-[11px] leading-5 text-muted">{dict.storageNote}</p>

        <button
          type="button"
          onClick={clear}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-200 transition hover:bg-red-500/15"
        >
          <Icon name="trash" size={14} />
          {dict.clearHistory}
        </button>

        <p className="mt-4 text-center text-[10px] text-muted/60">
          ምንጭ AI · Minch AI · v0.1.0
        </p>
      </div>
    </div>
  );
}
