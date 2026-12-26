import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd(), true);
const args = process.argv.slice(2);
const vectors = args.includes("--vectors");
const external = args.includes("--external");
const counts = (args.find(value => /^[0-9,]+$/.test(value)) ?? "1000,10000,50000").split(",").map(Number);
if (counts.some(count => !Number.isSafeInteger(count) || count < 100 || count > 2_000_000)) {
  throw new Error("Pass increasing chunk counts between 100 and 2,000,000.");
}
const dir = external ? undefined : await mkdtemp(join(tmpdir(), "atlas-benchmark-"));
if (dir) {
  process.env.ATLAS_MODE = "demo";
  process.env.ATLAS_DATA_DIR = dir;
}
const { database } = await import("../lib/db");
const { embeddingModel } = await import("../lib/config");
const { searchPassages } = await import("../lib/retrieval");
const db = await database();
const tenant = `benchmark-${randomUUID()}`;
const result: Array<Record<string, number>> = [];
const round = (value: number) => Math.round(value * 100) / 100;
const samples = ["atlasneedle000", "atlasneedle005", "atlasneedle023", "atlasneedle053", "atlasneedle097"];

try {
  await db.query('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,\'Benchmark\',$2,true,now(),now())', [tenant, `${tenant}@example.invalid`]);
  await db.query("INSERT INTO workspaces (id,name) VALUES ($1,'Synthetic benchmark')", [tenant]);
  const basicVector = JSON.stringify(Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0));
  let previous = 0;

  for (const target of [...new Set(counts)].sort((a, b) => a - b)) {
    const started = performance.now();
    for (let start = previous; start < target;) {
      const end = Math.min(target, start + (vectors ? 500 : 5000));
      await db.tx(async sql => {
        const doc = randomUUID();
        const version = randomUUID();
        await sql.query("INSERT INTO documents (id,workspace_id,owner_id,name,current_version_id) VALUES ($1,$2,$2,$3,$4)", [doc, tenant, `Synthetic batch ${start}`, version]);
        await sql.query(`INSERT INTO document_versions (id,document_id,checksum,status,chunk_count,embedding_model)
          VALUES ($1,$2,'synthetic','ready',$3,$4)`, [version, doc, end - start, vectors ? embeddingModel : null]);
        await sql.query(`INSERT INTO document_chunks (id,workspace_id,document_id,version_id,ordinal,location,body,embedding)
          SELECT gen_random_uuid(),$1,$2,$3,n-$4,NULL,
             'Synthetic Atlas benchmark passage '||n||'. '||
             CASE WHEN n%25=0 THEN 'atlasneedle'||lpad(((n/25)%100)::text,3,'0') ELSE 'ordinary project information' END,
             CASE WHEN $6::boolean THEN
               array_prepend(1.0::real,array_prepend((n%59)/100.0::real,array_fill(0.0::real,ARRAY[766])))::vector ELSE NULL END
          FROM generate_series($4::int,$5::int-1) AS n`,
        [tenant, doc, version, start, end, vectors]);
      });
      start = end;
    }
    const insertMs = performance.now() - started;
    previous = target;
    if (!external) await db.exec("ANALYZE document_chunks; ANALYZE documents; ANALYZE document_versions;");
    const timings: number[] = [];
    let matches = 0;
    const activeSamples = samples.filter(query => Number(query.slice(-3)) * 25 < target);
    for (let i = 0; i < 55; i += 1) {
      const query = activeSamples[i % activeSamples.length];
      const start = performance.now();
      const passages = await searchPassages(db, tenant, query, {
        semantic: false, embedding: vectors ? JSON.parse(basicVector) : undefined,
      });
      if (i < 5) continue;
      timings.push(performance.now() - start);
      if (passages.some(passage => passage.body.includes(query))) matches += 1;
    }
    timings.sort((a, b) => a - b);
    result.push({
      chunks: target, newChunksPerSecond: Math.round((target - (result.at(-1)?.chunks ?? 0)) * 1000 / insertMs),
      p50Ms: round(timings[Math.floor(timings.length * .5)]), p95Ms: round(timings[Math.floor(timings.length * .95)]),
      labeledHits: matches, labeledQueries: timings.length,
    });
  }
  console.log(`${external ? "Configured database" : "Embedded PostgreSQL demo"} · ${vectors ? "hybrid with synthetic embeddings" : "keyword retrieval"}`);
  console.table(result);
} finally {
  await db.query("DELETE FROM workspaces WHERE id=$1", [tenant]);
  await db.query('DELETE FROM "user" WHERE id=$1', [tenant]);
  await db.close();
  if (dir) await rm(dir, { recursive: true, force: true });
}
