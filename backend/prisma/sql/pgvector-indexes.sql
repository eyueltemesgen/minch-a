-- Run after `prisma db push`:
--   psql "$DATABASE_URL" -f backend/prisma/sql/pgvector-indexes.sql
--
-- Prisma cannot express ANN indexes on Unsupported("vector") columns, so they
-- live here. HNSW with cosine distance matches the <=> operator used by
-- backend/src/lib/rag.ts.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE INDEX IF NOT EXISTS knowledge_chunks_embedding_hnsw
  ON knowledge_chunks
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- Trigram index for lexical fallback search over chunk text.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS knowledge_chunks_content_trgm
  ON knowledge_chunks
  USING gin (content gin_trgm_ops);
