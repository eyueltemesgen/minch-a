"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { Icon } from "@/components/icon";
import { MessageList } from "@/components/message-list";
import { PromptBox } from "@/components/prompt-box";
import { SettingsDialog } from "@/components/settings-dialog";
import { Sidebar } from "@/components/sidebar";
import { TopNav } from "@/components/top-nav";
import { getDictionary } from "@/lib/i18n";
import { STORAGE_KEYS, getSessionId, readString, writeString } from "@/lib/storage";
import { useChat, type AttachmentInput } from "@/lib/use-chat";
import type { Capability, Language, ModelId } from "@/lib/types";

const LANGUAGES: readonly Language[] = ["auto", "am", "om", "ti", "en"];
const MODELS: readonly ModelId[] = ["minch-1.0-pro", "minch-1.0-flash", "minch-1.0-voice"];
const ETHIOPIC = /[\u1200-\u137F\u1380-\u139F\u2D80-\u2DDF\uAB00-\uAB2F]/;

function isLanguage(value: string | null): value is Language {
  return value !== null && (LANGUAGES as readonly string[]).includes(value);
}

function isModel(value: string | null): value is ModelId {
  return value !== null && (MODELS as readonly string[]).includes(value);
}

export function MinchApp() {
  const [language, setLanguage] = useState<Language>("auto");
  const [model, setModel] = useState<ModelId>("minch-1.0-pro");
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sessionId, setSessionId] = useState("");
  const settingsLoaded = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const {
    conversations,
    activeConversation,
    activeId,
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
  } = useChat();

  const dict = getDictionary(language);
  const messages = activeConversation?.messages ?? [];
  const lastMessage = messages[messages.length - 1];
  const lastLength = lastMessage?.content.length ?? 0;

  useEffect(() => {
    const savedLanguage = readString(STORAGE_KEYS.language);
    if (isLanguage(savedLanguage)) setLanguage(savedLanguage);
    const savedModel = readString(STORAGE_KEYS.model);
    if (isModel(savedModel)) setModel(savedModel);
    setSidebarCollapsed(readString(STORAGE_KEYS.sidebar) === "collapsed");
    setSessionId(getSessionId());
    settingsLoaded.current = true;
  }, []);

  useEffect(() => {
    if (!settingsLoaded.current) return;
    writeString(STORAGE_KEYS.language, language);
  }, [language]);

  useEffect(() => {
    if (!settingsLoaded.current) return;
    writeString(STORAGE_KEYS.model, model);
  }, [model]);

  useEffect(() => {
    if (!settingsLoaded.current) return;
    writeString(STORAGE_KEYS.sidebar, sidebarCollapsed ? "collapsed" : "expanded");
  }, [sidebarCollapsed]);

  useEffect(() => {
    document.documentElement.lang = language === "auto" ? "en" : language;
  }, [language]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distance < 220) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages.length, lastLength, isStreaming]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [activeId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        newChat();
        setMobileOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [newChat]);

  const handleSubmit = useCallback(
    ({ text, attachments }: { text: string; attachments: AttachmentInput[] }) => {
      void send({
        text,
        attachments,
        language,
        model,
        capabilities,
        errorPrefix: dict.errorPrefix,
      });
      if (window.matchMedia("(max-width: 767px)").matches) {
        setMobileOpen(false);
      }
    },
    [capabilities, dict.errorPrefix, language, model, send],
  );

  const toggleCapability = useCallback((capability: Capability) => {
    setCapabilities((current) =>
      current.includes(capability)
        ? current.filter((item) => item !== capability)
        : [...current, capability],
    );
  }, []);

  const handleNewChat = useCallback(() => {
    newChat();
    setDraft("");
    setMobileOpen(false);
  }, [newChat]);

  const handleSelectConversation = useCallback(
    (id: string) => {
      selectConversation(id);
      setDraft("");
      setMobileOpen(false);
    },
    [selectConversation],
  );

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
    setMobileOpen(false);
  }, []);

  return (
    <div className="flex h-dvh overflow-hidden">
      <Sidebar
        dict={dict}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileOpen}
        conversations={conversations}
        activeId={activeId}
        onNewChat={handleNewChat}
        onSelect={handleSelectConversation}
        onDelete={deleteConversation}
        onCloseMobile={() => setMobileOpen(false)}
        onOpenSettings={openSettings}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopNav
          dict={dict}
          language={language}
          model={model}
          sidebarCollapsed={sidebarCollapsed}
          onLanguageChange={setLanguage}
          onModelChange={setModel}
          onToggleSidebar={() => setSidebarCollapsed((current) => !current)}
          onOpenMobile={() => setMobileOpen(true)}
          onOpenSettings={openSettings}
        />

        <div ref={scrollRef} className="sidebar-scroll min-h-0 flex-1 overflow-y-auto">
          {activeConversation ? (
            <MessageList dict={dict} conversation={activeConversation} onRate={rate} />
          ) : (
            <EmptyState
              dict={dict}
              onSuggestion={(prompt) => handleSubmit({ text: prompt, attachments: [] })}
            />
          )}
        </div>

        <div className="shrink-0 border-t border-line/50 bg-obsidian/90 px-3 pb-2.5 pt-2.5 sm:px-6 sm:pb-4">
          <div className="mx-auto w-full max-w-3xl">
            {offline && (
              <div
                role="status"
                className="animate-fade mb-2 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] leading-5 text-amber-200"
              >
                <span className="flex-1">{dict.offline}</span>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="animate-fade mb-2 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] leading-5 text-red-200"
              >
                <span className="flex-1">{error}</span>
                <button
                  type="button"
                  onClick={() => void retry(dict.errorPrefix)}
                  disabled={isStreaming || offline}
                  className="shrink-0 rounded-md border border-red-400/40 px-2 py-0.5 font-medium transition hover:bg-red-400/20 disabled:opacity-50"
                >
                  {dict.retry}
                </button>
                <button
                  type="button"
                  onClick={clearError}
                  aria-label={dict.close}
                  className="shrink-0 text-red-200/70 transition hover:text-red-100"
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            )}

            <PromptBox
              dict={dict}
              language={language}
              value={draft}
              onChange={setDraft}
              onSubmit={handleSubmit}
              isStreaming={isStreaming}
              onStop={stop}
              capabilities={capabilities}
              onToggleCapability={toggleCapability}
            />

            <p
              className={`mt-1 text-center text-[10px] leading-4 text-muted/55 ${
                ETHIOPIC.test(dict.disclaimer) ? "font-ethiopic" : ""
              }`}
            >
              {dict.disclaimer}
            </p>
          </div>
        </div>
      </div>

      <SettingsDialog
        open={settingsOpen}
        dict={dict}
        sessionId={sessionId}
        language={language}
        model={model}
        onClose={() => setSettingsOpen(false)}
        onClearAll={clearAll}
      />
    </div>
  );
}
