"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { LANGUAGE_OPTIONS, MODEL_OPTIONS, type Dictionary } from "@/lib/i18n";
import type { Language, ModelId } from "@/lib/types";

export interface TopNavProps {
  dict: Dictionary;
  language: Language;
  model: ModelId;
  sidebarCollapsed: boolean;
  onLanguageChange: (language: Language) => void;
  onModelChange: (model: ModelId) => void;
  onToggleSidebar: () => void;
  onOpenMobile: () => void;
  onOpenSettings: () => void;
}

export function TopNav({
  dict,
  language,
  model,
  sidebarCollapsed,
  onLanguageChange,
  onModelChange,
  onToggleSidebar,
  onOpenMobile,
  onOpenSettings,
}: TopNavProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const currentModel = MODEL_OPTIONS.find((option) => option.id === model) ?? MODEL_OPTIONS[0];

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-1.5 border-b border-line/70 bg-obsidian/85 px-2 backdrop-blur-md sm:gap-2 sm:px-4">
      <button
        type="button"
        onClick={onOpenMobile}
        aria-label={dict.openMenu}
        className="icon-button md:hidden"
      >
        <Icon name="menu" size={19} />
      </button>

      <button
        type="button"
        onClick={onToggleSidebar}
        aria-label={sidebarCollapsed ? dict.expandSidebar : dict.collapseSidebar}
        title={sidebarCollapsed ? dict.expandSidebar : dict.collapseSidebar}
        className="icon-button hidden md:inline-flex"
      >
        <Icon name={sidebarCollapsed ? "sidebar-open" : "sidebar-close"} size={18} />
      </button>

      <div className="relative shrink-0" ref={menuRef}>
        <button
          type="button"
          onClick={() => setMenuOpen((open) => !open)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="flex items-center gap-1.5 rounded-full border border-transparent px-2 py-1.5 text-[13px] font-medium text-ink transition hover:border-line hover:bg-white/5 sm:text-sm"
        >
          <span className="hidden h-1.5 w-1.5 rounded-full bg-gradient-to-r from-gold to-emerald sm:block" />
          <span className="truncate">{currentModel?.label ?? "Minch 1.0"}</span>
          <Icon
            name="chevron-down"
            size={14}
            className={`text-muted transition-transform ${menuOpen ? "rotate-180" : ""}`}
          />
        </button>

        {menuOpen && (
          <div
            role="menu"
            className="animate-fade absolute left-0 top-full z-50 mt-2 w-64 overflow-hidden rounded-2xl border border-line bg-elevated p-1.5 shadow-2xl"
          >
            <p className="px-2.5 pb-1 pt-1.5 text-[10px] uppercase tracking-[0.14em] text-muted/70">
              {dict.modelSection}
            </p>
            {MODEL_OPTIONS.map((option) => {
              const selected = option.id === model;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  onClick={() => {
                    onModelChange(option.id);
                    setMenuOpen(false);
                  }}
                  className={`flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition hover:bg-white/5 ${
                    selected ? "bg-white/5" : ""
                  }`}
                >
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-line text-gold">
                    {selected ? <Icon name="check" size={12} /> : null}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-ink">{option.label}</span>
                    <span className="block text-[11px] leading-4 text-muted">
                      {dict.modelDescriptions[option.id]}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1">
        <div
          role="group"
          aria-label={dict.languageSection}
          className="no-scrollbar flex min-w-0 items-center gap-0.5 overflow-x-auto"
        >
          {LANGUAGE_OPTIONS.map((option) => {
            const active = option.id === language;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onLanguageChange(option.id)}
                aria-pressed={active}
                className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-medium transition sm:px-2.5 sm:text-xs ${
                  active
                    ? "bg-gradient-to-r from-gold to-emerald text-obsidian"
                    : "text-muted hover:bg-white/5 hover:text-ink"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label={dict.settings}
          title={dict.settings}
          className="icon-button shrink-0"
        >
          <Icon name="tune" size={17} />
        </button>
        <Link
          href="/developers"
          className="hidden rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-muted transition hover:border-gold hover:text-ink sm:block"
          title="API keys, docs and playground"
        >
          API
        </Link>
      </div>
    </header>
  );
}
