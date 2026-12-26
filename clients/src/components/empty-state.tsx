import { Icon } from "@/components/icon";
import type { Dictionary } from "@/lib/i18n";

const ETHIOPIC = /[\u1200-\u137F\u1380-\u139F\u2D80-\u2DDF\uAB00-\uAB2F]/;

function hasEthiopic(text: string): boolean {
  return ETHIOPIC.test(text);
}

export function EmptyState({
  dict,
  onSuggestion,
}: {
  dict: Dictionary;
  onSuggestion: (prompt: string) => void;
}) {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col items-center justify-center px-4 py-10 sm:py-14">
      <div className="mb-3 flex items-center gap-2 text-[10px] uppercase tracking-[0.24em] text-muted/70">
        <span className="h-1 w-1 rounded-full bg-gold" />
        <span className="font-ethiopic text-[11px] tracking-normal">ምንጭ AI</span>
        <span className="h-1 w-1 rounded-full bg-emerald" />
      </div>

      <h1 className="text-center text-4xl font-semibold leading-[1.06] tracking-tight sm:text-5xl md:text-6xl">
        {dict.greeting.map((line, index) => (
          <span
            key={`${line}-${index}`}
            className={`gradient-text block ${hasEthiopic(line) ? "font-ethiopic" : ""} ${
              index > 0 ? "mt-1 text-[0.74em]" : ""
            }`}
          >
            {line}
          </span>
        ))}
      </h1>

      <p
        className={`mt-4 max-w-xl text-center text-sm text-muted sm:text-base ${
          hasEthiopic(dict.subtitle) ? "font-ethiopic" : ""
        }`}
      >
        {dict.subtitle}
      </p>

      <div className="mt-9 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
        {dict.suggestions.map((suggestion) => (
          <button
            key={suggestion.title}
            type="button"
            onClick={() => onSuggestion(suggestion.prompt)}
            className="group flex items-start gap-3 rounded-2xl border border-line bg-surface/60 p-3.5 text-left transition hover:-translate-y-0.5 hover:border-gold/35 hover:bg-elevated"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-gold/20 to-emerald/20 text-gold ring-1 ring-line transition group-hover:from-gold/30 group-hover:to-emerald/25">
              <Icon name={suggestion.icon} size={17} />
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-ink">{suggestion.title}</span>
              <span className="mt-0.5 block text-[11px] leading-5 text-muted">
                {suggestion.description}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
