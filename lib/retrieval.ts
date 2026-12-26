import type { Sql } from "./db";
import { embeddingModel, production } from "./config";
import { embed, clip } from "./model";
import type { Citation } from "./types";

const stop = new Set("a an the of and are is was were be in on with its it my our me or to can i do does did what when where why how which who about tell show find for please ask using could would should document file library this that your you".split(" "));
export function searchTerms(query: string) {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)?.filter(term => !stop.has(term) && term.length <= 60) ?? [])].slice(0, 18);
}

export async function searchPassages(sql: Sql, workspaceId: string, query: string, settings: {
  documentIds?: string[]; limit?: number; semantic?: boolean; signal?: AbortSignal; embedding?: number[];
} = {}) {
  const terms = searchTerms(query);
  const tsQuery = terms.join(" | ");
  const limit = Math.min(settings.limit ?? 6, 30);
  const documentIds = settings.documentIds?.length ? settings.documentIds : null;
  let embedding = settings.embedding;
  if (!embedding && production && settings.semantic !== false && query.trim()) {
    try {
      [embedding] = await embed([clip(query, 900)], settings.signal);
    } catch {
      if (settings.signal?.aborted) return [];
      // An unavailable embedding provider must not prevent keyword retrieval.
    }
  }
  const results = new Map<string, { passage: Citation; rank: number }>();
  const add = (rows: Citation[]) => rows.forEach((passage, index) => {
    const existing = results.get(passage.id);
    results.set(passage.id, { passage, rank: (existing?.rank ?? 0) + 1 / (40 + index + 1) });
  });
  const scope = `c.workspace_id=$1 AND d.workspace_id=$1 AND NOT d.archived AND d.current_version_id=c.version_id
      AND ($2::uuid[] IS NULL OR d.id=ANY($2))`;
  if (tsQuery) {
    add((await sql.query<Citation>(
      `WITH q AS (SELECT to_tsquery('simple',$3) AS query),
       matches AS (
         SELECT c.id,d.name,c.location,c.body,ts_rank(c.search,q.query) AS rank
         FROM document_chunks c JOIN documents d ON d.id=c.document_id CROSS JOIN q
         WHERE ${scope} AND c.search @@ q.query
         ORDER BY rank DESC,c.id LIMIT $4
       ), named AS (
         SELECT c.id,d.name,c.location,c.body,0.04::real AS rank
         FROM documents d JOIN document_chunks c ON c.document_id=d.id CROSS JOIN q
         WHERE ${scope} AND c.ordinal<2 AND to_tsvector('simple',d.name) @@ q.query
         ORDER BY d.updated_at DESC,c.ordinal,c.id LIMIT $4
       )
       SELECT id,name,location,body FROM (
         SELECT DISTINCT ON (id) id,name,location,body,rank FROM (SELECT * FROM matches UNION ALL SELECT * FROM named) combined
         ORDER BY id,rank DESC
       ) ranked ORDER BY rank DESC,id LIMIT $4`,
      [workspaceId, documentIds, tsQuery, limit * 3],
    )).rows);
  }
  if (embedding) {
    add((await sql.query<Citation>(
      `SELECT id,name,location,body FROM (
         SELECT c.id,d.name,c.location,c.body,c.embedding <=> $3::vector AS distance
         FROM document_chunks c JOIN documents d ON d.id=c.document_id
           JOIN document_versions v ON v.id=c.version_id
         WHERE ${scope} AND c.embedding IS NOT NULL AND v.embedding_model=$4
         ORDER BY c.embedding <=> $3::vector LIMIT $5
       ) nearest WHERE distance < 0.76 ORDER BY distance`,
      [workspaceId, documentIds, JSON.stringify(embedding), embeddingModel, limit * 3],
    )).rows);
  }
  if (!results.size && documentIds && !tsQuery) {
    add((await sql.query<Citation>(
      `SELECT c.id,d.name,c.location,c.body FROM document_chunks c JOIN documents d ON d.id=c.document_id
       WHERE ${scope} ORDER BY c.ordinal,c.id LIMIT $3`,
      [workspaceId, documentIds, limit],
    )).rows);
  }
  return [...results.values()].sort((a, b) => b.rank - a.rank).slice(0, limit).map(item => item.passage);
}
