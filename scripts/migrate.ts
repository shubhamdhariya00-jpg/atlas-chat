import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd(), true);
const { migrateDatabase } = await import("../lib/db");
await migrateDatabase();
console.log("Database migrations applied.");
