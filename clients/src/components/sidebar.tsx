"use client";

import { useEffect } from "react";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import type { Dictionary } from "@/lib/i18n";
import type { Conversation } from "@/lib/types";

interface SidebarContentProps {
  dict: Dictionary;
  collapsed: boolean;
  conversations: Conversation[];
  activeId: string | null;
  onNewChat: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
  onCloseMobile?: () => void;
}

function SidebarContent({
  dict,
  collapsed,
  conversations,
  activeId,
  onNewChat,
  onSelect,
  onDelete,
  onOpenSettings,
  onCloseMobile,
}: SidebarContentProps) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className={`flex items-center gap-2.5 pt-4 ${
          collapsed ? "flex-col px-2" : "px-3"
        }`}
      >
        <Logo size={collapsed ? 32 : 36} className="shrink-0 drop-shadow-[0_0_10px_rgba(245,158,11,0.25)]" />
        {!collapsed && (
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="truncate text-[15px] font-semibold tracking-tight text-ink">Minch AI</span>
              <span className="font-ethiopic text-[12px] text-gold/90">ምንጭ</span>
            </div>
            <p className="truncate text-[11px] leading-4 text-muted">{dict.brandTagline}</p>
          </div>
        )}
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label={dict.close}
            className="icon-button ml-auto md:hidden"
          >
            <Icon name="close" size={18} />
          </button>
        )}
      </div>

      <div className={collapsed ? "px-2 pt-5" : "px-2.5 pt-5"}>
        <button
          type="button"
          onClick={onNewChat}
          title={dict.newChat}
          className={`gradient-border bg-surface text-ink transition hover:bg-elevated ${
            collapsed
              ? "mx-auto flex h-11 w-11 items-center justify-center rounded-full"
              : "flex w-full items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium"
          }`}
        >
          <Icon name="plus" size={18} className="text-gold" />
          {!collapsed && <span>{dict.newChat}</span>}
        </button>
      </div>

      {collapsed ? (
        <div className="flex-1" />
      ) : (
        <div className="sidebar-scroll mt-5 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          <div className="flex items-center justify-between px-2 pb-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted/80">
              {dict.recentChats}
            </span>
            <span className="text-[10px] text-muted/60">{conversations.length}</span>
          </div>

          {conversations.length === 0 ? (
            <p className="px-2 text-xs leading-5 text-muted/70">{dict.noChats}</p>
          ) : (
            <ul className="space-y-0.5">
              {conversations.map((conversation) => {
                const active = conversation.id === activeId;
                return (
                  <li key={conversation.id} className="group relative">
                    {active && (
                      <span className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded bg-gold" />
                    )}
                    <button
                      type="button"
                      onClick={() => onSelect(conversation.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 pr-8 text-left text-[13px] transition ${
                        active
                          ? "bg-white/5 text-ink"
                          : "text-muted hover:bg-white/[0.04] hover:text-ink"
                      }`}
                    >
                      <Icon
                        name="sparkle"
                        size={14}
                        className={active ? "shrink-0 text-gold" : "shrink-0 text-muted/60"}
                      />
                      <span className="truncate">{conversation.title || dict.untitled}</span>
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDelete(conversation.id);
                      }}
                      aria-label={dict.deleteChat}
                      title={dict.deleteChat}
                      className="absolute right-1 top-1/2 hidden -translate-y-1/2 rounded-md p-1.5 text-muted/60 transition hover:bg-white/5 hover:text-red-400 group-focus-within:block group-hover:block"
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <div className={`mt-auto border-t border-line/80 ${collapsed ? "px-2 py-3" : "p-2.5"}`}>
        <div className={collapsed ? "flex flex-col items-center gap-1" : "flex items-center gap-2 px-1"}>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-gold/25 to-emerald/25 text-gold ring-1 ring-line">
            <Icon name="user" size={15} />
          </span>
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12px] font-medium text-ink">{dict.guest}</p>
              <p className="truncate text-[10px] text-muted/70">Minch 1.0 · Beta</p>
            </div>
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label={dict.settings}
            title={dict.settings}
            className="icon-button"
          >
            <Icon name="tune" size={17} />
          </button>
        </div>
      </div>
    </div>
  );
}

export interface SidebarProps extends Omit<SidebarContentProps, "onCloseMobile"> {
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({ mobileOpen, onCloseMobile, ...content }: SidebarProps) {
  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseMobile();
    };
    document.addEventListener("keydown", onKeyDown);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = "";
    };
  }, [mobileOpen, onCloseMobile]);

  return (
    <>
      <aside
        className={`hidden shrink-0 border-r border-line/80 bg-surface/60 backdrop-blur-sm transition-[width] duration-300 md:flex md:flex-col ${
          content.collapsed ? "w-[80px]" : "w-[280px]"
        }`}
      >
        <SidebarContent {...content} />
      </aside>

      <div
        className={`fixed inset-0 z-40 bg-black/60 backdrop-blur-sm transition-opacity duration-300 md:hidden ${
          mobileOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        aria-hidden="true"
      >
        <button
          type="button"
          onClick={onCloseMobile}
          className="absolute inset-0 h-full w-full cursor-default"
          aria-label={content.dict.close}
          tabIndex={-1}
        />
      </div>

      <aside
        role="dialog"
        aria-modal="true"
        aria-label={content.dict.recentChats}
        aria-hidden={!mobileOpen}
        className={`fixed inset-y-0 left-0 z-50 flex w-[86vw] max-w-[330px] flex-col border-r border-line bg-surface shadow-2xl transition-transform duration-300 md:hidden ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <SidebarContent {...content} collapsed={false} onCloseMobile={onCloseMobile} />
      </aside>
    </>
  );
}
