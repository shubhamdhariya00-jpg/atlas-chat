import { createHash, randomUUID } from "node:crypto";
import type { requireWorkspace } from "./auth";
import { maxUpload, production } from "./config";
import { fileType, validateBytes } from "./extract";
import { cursorParams, HttpError, json, paginate } from "./http";
import { kickDemoWorker } from "./ingestion";
import { deleteObject, putObject, readObject, signedDownload } from "./storage";
import type { Citation, Document } from "./types";

type Context = Awaited<ReturnType<typeof requireWorkspace>>;

export async function listDocuments({ db, workspace, user }: Context, url: URL) {
  const [date, id] = cursorParams(url.searchParams.get("cursor"));
  const q = url.searchParams.get("q")?.trim().slice(0, 150) ?? "";
  const rows = (await db.query<Document>(`
    SELECT d.id,d.name,d.updated_at::text,
           COALESCE(v.status,'queued') AS status,v.error,d.current_version_id IS NOT NULL AS indexed,
           COALESCE(current_version.chunk_count,0) AS chunks,(d.owner_id=$2 OR $3) AS "canManage"
    FROM documents d LEFT JOIN LATERAL (
      SELECT status,error FROM document_versions WHERE document_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1
    ) v ON true LEFT JOIN document_versions current_version ON current_version.id=d.current_version_id
    WHERE d.workspace_id=$1 AND NOT d.archived
      AND ($4='' OR strpos(lower(d.name),lower($4))>0)
      AND ($5::timestamptz IS NULL OR (d.updated_at,d.id)<($5::timestamptz,$6::uuid))
    ORDER BY d.updated_at DESC,d.id DESC LIMIT 31`, [workspace.id, user.id, workspace.role !== "member", q, date, id])).rows;
  kickDemoWorker();
  return paginate(rows);
}

async function uploadedBytes(request: Request) {
  if (Number(request.headers.get("content-length")) > maxUpload) throw new HttpError(413, "Files may be up to 15 MB.");
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "Choose a file to upload.");
  const parts: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxUpload) {
      await reader.cancel();
      throw new HttpError(413, "Files may be up to 15 MB.");
    }
    parts.push(value);
  }
  return Buffer.concat(parts, total);
}

export async function uploadDocument(ctx: Context, request: Request, url: URL, replacing?: string, operatorImport = false) {
  const name = (url.searchParams.get("name") ?? "").replace(/[\u0000-\u001f/\\]/g, "").trim();
  if (!name || name.length > 220) throw new HttpError(400, "Choose a file with a name of 220 characters or fewer.");
  const type = fileType(name);
  const { db, workspace, user } = ctx;
  const bytes = await uploadedBytes(request);
  validateBytes(type, bytes);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const version = randomUUID();
  const storageKey = `uploads/${version}`;
  await putObject(storageKey, bytes);
  let used = false;
  try {
    const result = await db.tx(async sql => {
      await sql.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [workspace.id]);
      if (!operatorImport) {
        const [rate] = (await sql.query<{ count: number }>(`
          SELECT count(*)::int FROM document_versions v JOIN documents d ON d.id=v.document_id
          WHERE d.workspace_id=$1 AND v.created_at>now()-interval '1 hour'`, [workspace.id])).rows;
        if (rate.count >= 100) throw new HttpError(429, "This workspace reached its hourly upload limit.");
      }
      if (!replacing) {
        const [duplicate] = (await sql.query<{ id: string }>(
          `SELECT d.id FROM documents d JOIN document_versions v ON v.document_id=d.id
           WHERE d.workspace_id=$1 AND NOT d.archived AND d.name=$2 AND v.checksum=$3
           ORDER BY v.created_at DESC LIMIT 1`,
          [workspace.id, name, checksum],
        )).rows;
        if (duplicate) return { id: duplicate.id, duplicate: true };
      }
      const id = replacing ?? randomUUID();
      if (replacing) {
        const [doc] = (await sql.query<{ name: string }>(
          "SELECT name FROM documents WHERE id=$1 AND workspace_id=$2 AND NOT archived AND (owner_id=$3 OR $4) FOR UPDATE",
          [id, workspace.id, user.id, workspace.role !== "member"],
        )).rows;
        if (!doc) throw new HttpError(404, "Document not found.");
        if (fileType(doc.name) !== type) throw new HttpError(400, "A new version must use the original file format.");
      } else {
        await sql.query("INSERT INTO documents (id,workspace_id,owner_id,name) VALUES ($1,$2,$3,$4)", [id, workspace.id, user.id, name]);
      }
      const [inserted] = (await sql.query(
        "INSERT INTO document_versions (id,document_id,checksum,storage_key) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id",
        [version, id, checksum, storageKey],
      )).rows;
      if (!inserted) return { id, duplicate: true };
      await sql.query("INSERT INTO ingestion_jobs (id,version_id) VALUES ($1,$2)", [randomUUID(), version]);
      await sql.query("UPDATE documents SET updated_at=now() WHERE id=$1", [id]);
      return { id, duplicate: false };
    });
    used = !result.duplicate;
    kickDemoWorker();
    return result;
  } finally {
    if (!used) await deleteObject(storageKey).catch(async () => {
      await db.query("INSERT INTO storage_cleanup (storage_key) VALUES ($1) ON CONFLICT DO NOTHING", [storageKey]);
    });
  }
}

export async function retryDocument({ db, user, workspace }: Context, id: string) {
  const retried = await db.tx(async sql => {
    const [job] = (await sql.query<{ version_id: string }>(
      `UPDATE ingestion_jobs SET status='queued',attempts=0,lease_id=NULL,available_at=now()
       WHERE status='failed' AND version_id=(
         SELECT v.id FROM document_versions v JOIN documents d ON d.id=v.document_id
         WHERE d.id=$1 AND d.workspace_id=$2 AND NOT d.archived AND (d.owner_id=$3 OR $4)
         ORDER BY v.created_at DESC,v.id DESC LIMIT 1
       ) RETURNING version_id`,
      [id, workspace.id, user.id, workspace.role !== "member"],
    )).rows;
    if (!job) return false;
    await sql.query("UPDATE document_versions SET status='queued',error=NULL WHERE id=$1", [job.version_id]);
    return true;
  });
  if (!retried) throw new HttpError(404, "No failed upload is available to retry.");
  kickDemoWorker();
}

export async function removeDocument({ db, user, workspace }: Context, id: string) {
  await db.tx(async sql => {
    const [doc] = (await sql.query(
      "SELECT id FROM documents WHERE id=$1 AND workspace_id=$2 AND (owner_id=$3 OR $4) FOR UPDATE",
      [id, workspace.id, user.id, workspace.role !== "member"],
    )).rows;
    if (!doc) throw new HttpError(404, "Document not found.");
    await sql.query(`INSERT INTO storage_cleanup(storage_key) SELECT storage_key FROM document_versions
      WHERE document_id=$1 AND storage_key IS NOT NULL ON CONFLICT DO NOTHING`, [id]);
    await sql.query("DELETE FROM documents WHERE id=$1", [id]);
  });
  kickDemoWorker();
}

export async function getCitation({ db, workspace }: Context, id: string) {
  const [citation] = (await db.query<Citation>(
    `SELECT c.id,d.name,c.location,c.body FROM document_chunks c JOIN documents d ON d.id=c.document_id
     JOIN document_versions v ON v.id=c.version_id
     WHERE c.id=$1 AND c.workspace_id=$2 AND d.workspace_id=$2 AND NOT d.archived AND v.status='ready'`,
    [id, workspace.id],
  )).rows;
  if (!citation) throw new HttpError(404, "This source is no longer available.");
  return citation;
}

export async function downloadDocument({ db, workspace }: Context, id: string) {
  const [doc] = (await db.query<{ storage_key: string; name: string }>(
    `SELECT d.name,v.storage_key FROM documents d JOIN document_versions v ON v.id=d.current_version_id
     WHERE d.id=$1 AND d.workspace_id=$2 AND NOT d.archived AND v.storage_key IS NOT NULL`, [id, workspace.id],
  )).rows;
  if (!doc) throw new HttpError(404, "An original file is unavailable for this document.");
  if (production) return json({ signedUrl: await signedDownload(doc.storage_key) });
  return new Response(new Uint8Array(await readObject(doc.storage_key)), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(doc.name).replace(/'/g, "%27")}`,
      "Cache-Control": "no-store",
    },
  });
}
