import nextEnv from "@next/env";
import { setTimeout as delay } from "node:timers/promises";

nextEnv.loadEnvConfig(process.cwd(), true);
const { production, requireEnv } = await import("../lib/config");
if (!production) throw new Error("The demo processes files in the web process. The separate worker requires ATLAS_MODE=production.");
for (const key of ["DATABASE_URL", "OPENAI_API_KEY", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"]) requireEnv(key);
const { runNextJob, runCleanup } = await import("../lib/ingestion");
const { database } = await import("../lib/db");

let stopping = false;
process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });
console.log("Atlas ingestion worker started.");
while (!stopping) {
  try {
    const cleaned = await runCleanup();
    const worked = await runNextJob();
    if (!worked && !cleaned) await delay(1000);
  } catch {
    console.error("Worker operation failed. Retrying in five seconds.");
    await delay(5000);
  }
}
await (await database()).close();
