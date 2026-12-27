/**
 * Serialises the knowledge shards into knowledge-index.json.gz so a cold lambda
 * loads a ready-to-query index instead of re-tokenising every shard.
 *
 * Run after any ingestion: `npm run knowledge:index`.
 */
import { buildKnowledgeIndex } from "../src/lib/devapi/local-knowledge.ts";

const result = await buildKnowledgeIndex();
console.log(
  `index: ${result.entries} entries, ${(result.bytes / 1024 / 1024).toFixed(1)} MB, built in ${result.ms} ms -> ${result.path}`,
);
