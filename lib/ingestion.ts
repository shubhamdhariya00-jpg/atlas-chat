import { randomUUID } from "node:crypto";
import { database } from "./db";
import { embeddingModel, production } from "./config";
import { chunkSections, extract } from "./extract";
import { embed } from "./model";
import { deleteObject, readObject } from "./storage";

type Job = {
  id: string; version_id: string; document_id: string; workspace_id: string;
  name: string; storage_key: string; attempts: number; lease_id: string;
};

export async function runNextJob() {
  const db = await database();
  const lease = randomUUID();
  const job = await db.tx(async sql => {
    await sql.query(`WITH expired AS (
       UPDATE ingestion_jobs SET status='failed',lease_id=NULL WHERE status='working' AND lease_until<now() AND attempts>=3 RETURNING version_id
     ) UPDATE document_versions SET status='failed',error='Processing stopped before completion.' WHERE id IN (SELECT version_id FROM expired)`);
    const [claimed] = (await sql.query<Job>(`WITH claim AS (
      SELECT id FROM ingestion_jobs WHERE (status='queued' AND available_at<=now())
         OR (status='working' AND lease_until<now() AND attempts<3)
      ORDER BY available_at FOR UPDATE SKIP LOCKED LIMIT 1
    ), leased AS (
      UPDATE ingestion_jobs j SET status='working',attempts=attempts+1,lease_id=$1,lease_until=now()+interval '20 minutes'
      FROM claim WHERE j.id=claim.id RETURNING j.*
    )
    SELECT j.id,j.version_id,j.lease_id,j.attempts,v.document_id,v.storage_key,d.workspace_id,d.name
    FROM leased j JOIN document_versions v ON v.id=j.version_id JOIN documents d ON d.id=v.document_id`, [lease])).rows;
    if (claimed) await sql.query("UPDATE document_versions SET status='working',error=NULL WHERE id=$1", [claimed.version_id]);
    return claimed;
  });
  if (!job) return false;

  try {
    const file = await readObject(job.storage_key);
    const chunks = chunkSections(await extract(job.name, file));
    if (!chunks.length) throw new Error("No readable text was found. Scanned PDFs need OCR before uploading.");
    for (let start = 0; start < chunks.length; start += 50) {
      const batch = chunks.slice(start, start + 50);
      const vectors = await embed(batch.map(chunk => chunk.body));
      const rows = batch.map((chunk, index) => ({
        id: randomUUID(), ordinal: start + index, location: chunk.location, body: chunk.body,
        embedding: vectors[index] ? JSON.stringify(vectors[index]) : null,
      }));
      const inserted = await db.tx(async sql => {
        const [active] = (await sql.query("SELECT id FROM ingestion_jobs WHERE id=$1 AND lease_id=$2 FOR UPDATE", [job.id, lease])).rows;
        if (!active) return false;
        await sql.query(`INSERT INTO document_chunks (id,workspace_id,document_id,version_id,ordinal,location,body,embedding)
          SELECT value.id,$1,$2,$3,value.ordinal,value.location,value.body,value.embedding::vector
          FROM jsonb_to_recordset($4::jsonb) AS value(id uuid,ordinal int,location text,body text,embedding text)
          ON CONFLICT (version_id,ordinal) DO UPDATE SET body=EXCLUDED.body,location=EXCLUDED.location,embedding=EXCLUDED.embedding`,
          [job.workspace_id, job.document_id, job.version_id, JSON.stringify(rows)]);
        await sql.query("UPDATE ingestion_jobs SET lease_until=now()+interval '20 minutes' WHERE id=$1", [job.id]);
        return true;
      });
      if (!inserted) return true;
    }
    await db.tx(async sql => {
      const [doc] = (await sql.query("SELECT id FROM documents WHERE id=$1 AND NOT archived FOR UPDATE", [job.document_id])).rows;
      if (!doc) return;
      const [active] = (await sql.query("UPDATE ingestion_jobs SET status='done',lease_id=NULL WHERE id=$1 AND lease_id=$2 RETURNING id", [job.id, lease])).rows;
      if (!active) return;
      await sql.query("UPDATE document_versions SET status='ready',embedding_model=$2,chunk_count=$3 WHERE id=$1", [job.version_id, production ? embeddingModel : null, chunks.length]);
      await sql.query(`UPDATE documents d SET current_version_id=$2,updated_at=now()
        WHERE d.id=$1 AND (d.current_version_id IS NULL OR
          (SELECT created_at FROM document_versions WHERE id=d.current_version_id)
          <= (SELECT created_at FROM document_versions WHERE id=$2))`, [job.document_id, job.version_id]);
    });
  } catch (error) {
    const detail = error instanceof Error && /^(No readable|The extracted|PDFs may|The DOCX)/.test(error.message)
      ? error.message : "Unable to process this file. Check the format or retry in a moment.";
    await db.tx(async sql => {
      const status = job.attempts >= 3 ? "failed" : "queued";
      const [active] = (await sql.query(
        "UPDATE ingestion_jobs SET status=$3,lease_id=NULL,available_at=now()+($4*interval '1 second') WHERE id=$1 AND lease_id=$2 RETURNING id",
        [job.id, lease, status, job.attempts * 5],
      )).rows;
      if (active) await sql.query("UPDATE document_versions SET status=$2,error=$3 WHERE id=$1", [job.version_id, status, detail]);
    });
  }
  return true;
}

export async function runCleanup() {
  const db = await database();
  const [item] = (await db.query<{ storage_key: string }>(
    `UPDATE storage_cleanup SET available_at=now()+interval '1 minute' WHERE storage_key=(
      SELECT storage_key FROM storage_cleanup WHERE available_at<=now() ORDER BY available_at FOR UPDATE SKIP LOCKED LIMIT 1
    ) RETURNING storage_key`,
  )).rows;
  if (!item) return false;
  await deleteObject(item.storage_key);
  await db.query("DELETE FROM storage_cleanup WHERE storage_key=$1", [item.storage_key]);
  return true;
}

const state = globalThis as typeof globalThis & { atlasDemoTick?: Promise<void> };
export function kickDemoWorker() {
  if (production || state.atlasDemoTick) return;
  state.atlasDemoTick = (async () => {
    while (await runNextJob()) { /* Process available demo files serially. */ }
    while (await runCleanup()) { /* Remove files already deleted from retrieval. */ }
  })().catch(() => console.error("Demo ingestion worker failed.")).finally(() => { delete state.atlasDemoTick; });
}
