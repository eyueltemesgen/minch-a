import { LANGUAGE_LABELS, type UiLanguage } from "@/lib/language";

export const CAPABILITIES = [
  "deep-research",
  "live-search",
  "canvas",
  "ethiopic-translation",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

const CAPABILITY_DIRECTIVES: Record<Capability, string> = {
  "deep-research":
    "Deep Research is on: structure long answers with sections, cite the reasoning steps, and state clearly which claims are general knowledge rather than verified sources.",
  "live-search":
    "Live Search is on but no browsing tool is attached to this request. Never invent sources or claim to have searched; say what you know from training data and offer to help the user verify.",
  canvas:
    "Canvas Mode is on: when the user asks for a document, plan or code artefact, return complete ready-to-use Markdown in a single fenced block or clean sections.",
  "ethiopic-translation":
    "Ethiopic Translation is on: when translating, preserve meaning and register, transliterate proper nouns where useful, and show the Ethiopic script output first.",
};

export interface SystemPromptOptions {
  language: UiLanguage;
  capabilities: readonly Capability[];
  context?: string;
  /** The caller already printed the identity sentence, so do not repeat it. */
  identityIntroduced?: boolean;
}

// Enumerating the four languages here made Qwen2.5-3B drift: "Hello there!"
// came back in Persian or Japanese, and naming the scripts made it worse
// (Tigrinya in, Chinese out). One plain instruction holds the language.
const BASE_PROMPT = [
  "You are Minch AI, 'The Gemini of Ethiopia' — an assistant built for Ethiopia and the Horn of Africa.",
  "Your name is Minch AI, written ምንጭ AI in Amharic.",
  "You understand Ethiopian history, geography, culture, law and the Grade 12 curriculum.",
  "Answer accurately and concisely. Show working for maths and science. Write code that runs. If you are unsure, say so instead of guessing.",
  "Answer in the language and script the user writes in.",
  // Asked "ስምህ ማን ነው?" alongside a real question, the model summarised the
  // question and never introduced itself.
  "If the user asks who you are, what your name is, or who built you, introduce yourself in one short sentence first, then answer whatever else they asked.",
].join(" ");

export function buildSystemPrompt(options: SystemPromptOptions): string {
  const sections = [BASE_PROMPT];

  if (options.language === "auto") {
    sections.push("Reply in the same language and script the user writes in.");
  } else {
    sections.push(`The user selected ${LANGUAGE_LABELS[options.language]}. Reply in that language.`);
  }

  if (options.identityIntroduced) {
    sections.push(
      "You have already told the user your name in this reply. Do not introduce yourself again; answer the rest of the message.",
    );
  }

  const directives = options.capabilities
    .map((capability) => CAPABILITY_DIRECTIVES[capability])
    .filter(Boolean);
  if (directives.length > 0) {
    sections.push(directives.join(" "));
  }

  if (options.context?.trim()) {
    sections.push(
      [
        "The extracts below come from an Ethiopian knowledge base. Use them as background, then answer in your own words, in the language the user wrote in.",
        "Never copy a passage verbatim, never print URLs, reference numbers, 'reference 1' or archive notices, and never list the extracts.",
        "An extract that does not answer the question must be ignored, even when it shares a word with it.",
        "If the extracts do not cover the question, answer from general knowledge and say briefly that the detail is not in your sources.",
        "",
        options.context.trim(),
      ].join("\n"),
    );
  }

  return sections.join("\n\n");
}

export function titleFromPrompt(prompt: string, maxLength = 60): string {
  const clean = prompt.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}
