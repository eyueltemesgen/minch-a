"use client";

import { useState, type ReactNode } from "react";
import { Icon } from "@/components/icon";

export interface MarkdownLabels {
  copy: string;
  copied: string;
}

const DEFAULT_LABELS: MarkdownLabels = { copy: "Copy", copied: "Copied" };

function safeHref(href: string): string | null {
  const trimmed = href.trim();
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://") || trimmed.startsWith("/")) {
    return trimmed;
  }
  return null;
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*|\[[^\]]+\]\([^)\s]+\))/g;
  const parts = text.split(pattern).filter((part) => part !== "");

  return parts.map((part, index) => {
    const key = `${keyPrefix}-${index}`;

    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={key}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }

    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link) {
      const label = link[1] ?? "";
      const href = safeHref(link[2] ?? "");
      return href ? (
        <a key={key} href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      ) : (
        <span key={key}>{label}</span>
      );
    }

    return <span key={key}>{part}</span>;
  });
}

function CodeBlock({ code, language, labels }: { code: string; language: string; labels: MarkdownLabels }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-line bg-obsidian/80">
      <div className="flex items-center justify-between border-b border-line px-3 py-1.5 text-[11px] uppercase tracking-wider text-muted">
        <span>{language || "code"}</span>
        <button
          type="button"
          onClick={copy}
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 normal-case tracking-normal transition hover:text-ink"
        >
          <Icon name={copied ? "check" : "copy"} size={13} />
          {copied ? labels.copied : labels.copy}
        </button>
      </div>
      <pre className="sidebar-scroll overflow-x-auto p-3 text-[13px] leading-6">
        <code className="font-mono text-ink/90">{code}</code>
      </pre>
    </div>
  );
}

export function Markdown({ text, labels = DEFAULT_LABELS }: { text: string; labels?: MarkdownLabels }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;
  let blockKey = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    const fence = /^```(\w*)/.exec(line);
    if (fence) {
      const language = fence[1] ?? "";
      index += 1;
      const code: string[] = [];
      while (index < lines.length && !/^```/.test(lines[index] ?? "")) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      index += 1;
      blocks.push(
        <CodeBlock key={`code-${blockKey++}`} code={code.join("\n")} language={language} labels={labels} />,
      );
      continue;
    }

    if (/^\s*$/.test(line)) {
      index += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${blockKey++}`} className="my-4 border-line" />);
      index += 1;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const content = renderInline(heading[2] ?? "", `h-${blockKey}`);
      if (level <= 2) {
        blocks.push(<h2 key={`h-${blockKey++}`}>{content}</h2>);
      } else {
        blocks.push(<h3 key={`h-${blockKey++}`}>{content}</h3>);
      }
      index += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index] ?? "")) {
        quote.push((lines[index] ?? "").replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push(
        <blockquote key={`quote-${blockKey++}`}>
          {renderInline(quote.join(" "), `q-${blockKey}`)}
        </blockquote>,
      );
      continue;
    }

    const ordered = /^\s*\d+\.\s+/.test(line);
    const unordered = /^\s*[-*+]\s+/.test(line);
    if (ordered || unordered) {
      const itemPattern = ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/;
      const items: string[] = [];
      while (index < lines.length && itemPattern.test(lines[index] ?? "")) {
        items.push((lines[index] ?? "").replace(itemPattern, ""));
        index += 1;
      }
      const rendered = items.map((item, itemIndex) => (
        <li key={`li-${blockKey}-${itemIndex}`}>{renderInline(item, `li-${blockKey}-${itemIndex}`)}</li>
      ));
      blocks.push(
        ordered ? (
          <ol key={`ol-${blockKey++}`}>{rendered}</ol>
        ) : (
          <ul key={`ul-${blockKey++}`}>{rendered}</ul>
        ),
      );
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? "";
      if (
        /^\s*$/.test(current) ||
        /^```/.test(current) ||
        /^(#{1,4})\s+/.test(current) ||
        /^>\s?/.test(current) ||
        /^\s*([-*+]|\d+\.)\s+/.test(current)
      ) {
        break;
      }
      paragraph.push(current);
      index += 1;
    }
    blocks.push(
      <p key={`p-${blockKey++}`}>{renderInline(paragraph.join(" "), `p-${blockKey}`)}</p>,
    );
  }

  return <>{blocks}</>;
}
