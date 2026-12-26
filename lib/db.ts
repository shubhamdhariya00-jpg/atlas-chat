import { createHash } from "node:crypto";
import { readFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Pool } from "pg";
import { dataDir, production, requireEnv } from "./config";

export interface Sql {
  query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(text: string): Promise<unknown>;
}

interface Database extends Sql {
  tx<T>(run: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const globalDb = globalThis as typeof globalThis & {
  atlasPool?: Pool;
  atlasDatabase?: Promise<Database>;
};

export function postgresPool() {
  return globalDb.atlasPool ??= new Pool({
    connectionString: requireEnv("DATABASE_URL"), max: 10,
    connectionTimeoutMillis: 5000, statement_timeout: 30000,
  });
}

async function openDb(): Promise<Database> {
  if (!production) {
    await mkdir(dataDir, { recursive: true });
    const db = await PGlite.create(join(dataDir, "postgres"), { extensions: { vector } });
    return { query: db.query.bind(db), exec: db.exec.bind(db), tx: db.transaction.bind(db), close: db.close.bind(db) };
  }
  const pool = postgresPool();
  return {
    query: (text, params) => pool.query(text, params),
    exec: text => pool.query(text),
    async tx(run) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await run({ query: (text, params) => client.query(text, params), exec: text => client.query(text) });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function migrate(db: Database) {
  await db.tx(async sql => {
    await sql.exec("SELECT pg_advisory_xact_lock(406138)");
    await sql.exec("CREATE TABLE IF NOT EXISTS atlas_migrations (name text PRIMARY KEY, checksum text NOT NULL)");
    const directory = join(process.cwd(), "db");
    const files = (await readdir(directory)).filter(name => /^\d+_.*\.sql$/.test(name)).sort();
    for (const name of files) {
      const source = await readFile(join(directory, name), "utf8");
      const checksum = createHash("sha256").update(source).digest("hex");
      const [applied] = (await sql.query<{ checksum: string }>("SELECT checksum FROM atlas_migrations WHERE name=$1", [name])).rows;
      if (applied && applied.checksum !== checksum) throw new Error(`Applied migration changed: ${name}`);
      if (applied) continue;
      await sql.exec(source);
      await sql.query("INSERT INTO atlas_migrations (name,checksum) VALUES ($1,$2)", [name, checksum]);
    }
  });
}

export function database() {
  if (!globalDb.atlasDatabase) {
    globalDb.atlasDatabase = openDb().then(async db => {
      if (!production) await migrate(db);
      return db;
    }).catch(error => {
      delete globalDb.atlasDatabase;
      throw error;
    });
  }
  return globalDb.atlasDatabase;
}

export async function migrateDatabase() {
  const db = await database();
  if (production) await migrate(db);
  await db.close();
}
