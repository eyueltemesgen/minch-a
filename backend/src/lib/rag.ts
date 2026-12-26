import { getEnv } from "@/lib/env";
import { databaseConfigured, prisma } from "@/lib/prisma";
import { embedText } from "@/lib/providers/embeddings";

export interface KnowledgeHit {
  id: string;
  content: string;
  title: string;
  source: string;
  url: string | null;
  similarity: number;
}

const MIN_SIMILARITY = 0.2;
const MAX_CONTEXT_CHARS_PER_HIT = 1200;

/**
 * Cosine-similarity search over Ethiopian knowledge chunks. Every failure
 * path degrades to "no context" so a missing embedding key or an empty vector
 * table never breaks a chat.
 */
export async function retrieveKnowledge(query: string, topK?: number): Promise<KnowledgeHit[]> {
  const env = getEnv();
  if (!env.MINCH_RAG_ENABLED || !databaseConfigured || !query.trim()) return [];

  try {
    const embedding = await embedText(query);
    if (!embedding) return [];

    const vector = `[${embedding.join(",")}]`;
    const limit = topK ?? env.MINCH_RAG_TOP_K;
    const rows = await prisma.$queryRaw<KnowledgeHit[]>`
      SELECT c.id,
             c.content,
             d.title,
             d.source,
             d.url,
             1 - (c.embedding <=> ${vector}::vector) AS similarity
      FROM "knowledge_chunks" c
      JOIN "knowledge_documents" d ON d.id = c."documentId"
      WHERE c.embedding IS NOT NULL
      ORDER BY c.embedding <=> ${vector}::vector
      LIMIT ${limit}
    `;

    return rows.filter((row) => Number(row.similarity) >= MIN_SIMILARITY);
  } catch (error) {
    console.warn(
      "[minch] RAG retrieval skipped:",
      error instanceof Error ? error.message : error,
    );
    return [];
  }
}

export function formatKnowledgeContext(hits: KnowledgeHit[]): string {
  return hits
    .map((hit, index) => {
      const excerpt = hit.content.replace(/\s+/g, " ").slice(0, MAX_CONTEXT_CHARS_PER_HIT);
      return `[${index + 1}] ${hit.title} — ${hit.source}\n${excerpt}`;
    })
    .join("\n\n");
}
