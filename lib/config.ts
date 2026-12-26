import { resolve } from "node:path";

export const production = process.env.ATLAS_MODE === "production";
export const dataDir = resolve(/*turbopackIgnore: true*/ process.env.ATLAS_DATA_DIR || ".atlas");
export const appUrl = process.env.APP_URL || "http://127.0.0.1:3000";
export const chatModel = process.env.OPENAI_MODEL || "gpt-5.4";
export const embeddingModel = process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small";
export const embeddingSize = 768;
export const maxUpload = 15 * 1024 * 1024;

export function positiveInt(value: string | undefined, fallback: number) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

export function requireEnv(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Configure ${name} before starting in production mode.`);
  return value;
}
