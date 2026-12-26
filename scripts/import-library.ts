import { createReadStream } from "node:fs";
import { opendir, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd(), true);
const [workspaceId, ownerEmail, directory] = process.argv.slice(2);
if (!workspaceId || !ownerEmail || !directory) {
  console.error("Usage: npm run import-library -- <workspace-id> <owner-email> <directory>");
  process.exit(1);
}

const { production, maxUpload } = await import("../lib/config");
if (!production) throw new Error("Bulk imports require the production database and object store.");
const { database } = await import("../lib/db");
const { uploadDocument } = await import("../lib/documents");
const db = await database();

async function* walk(path: string): AsyncGenerator<string> {
  for await (const entry of await opendir(path)) {
    const entryPath = join(path, entry.name);
    if (entry.isDirectory()) yield* walk(entryPath);
    if (entry.isFile() && [".pdf", ".docx", ".txt", ".md", ".markdown"].includes(extname(entry.name).toLowerCase())) yield entryPath;
  }
}

try {
  const [owner] = (await db.query<{ id: string; name: string; email: string; workspace_name: string }>(`
    SELECT u.id,u.name,u.email,w.name AS workspace_name
    FROM memberships m JOIN "user" u ON u.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=$1 AND u.email=$2 AND m.role='owner'`, [workspaceId, ownerEmail.trim().toLowerCase()])).rows;
  if (!owner) throw new Error("Supply the email of an existing owner of the target workspace.");
  let queued = 0;
  let duplicate = 0;
  let failed = 0;
  for await (const file of walk(resolve(directory))) {
    const name = basename(file);
    try {
      const size = (await stat(file)).size;
      if (size > maxUpload) throw new Error("File exceeds 15 MB.");
      const url = new URL("http://localhost/api/documents");
      url.searchParams.set("name", name);
      const headers = { "content-length": String(size) };
      const data = Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>;
      const request = new Request(url, { method: "POST", body: data, headers, duplex: "half" } as RequestInit);
      const result = await uploadDocument({
        db, user: owner, workspace: { id: workspaceId, name: owner.workspace_name, role: "owner" },
      }, request, url, undefined, true);
      if (result.duplicate) duplicate += 1;
      else queued += 1;
      if ((queued + duplicate) % 100 === 0) console.log({ queued, duplicate, failed });
    } catch (error) {
      failed += 1;
      console.error(`Could not enqueue ${JSON.stringify(name)}: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
  console.log({ queued, duplicate, failed });
  if (failed) process.exitCode = 1;
} finally {
  await db.close();
}
