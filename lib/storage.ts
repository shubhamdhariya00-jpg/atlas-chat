import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { GetObjectCommand, PutObjectCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { dataDir, production, requireEnv } from "./config";

let client: S3Client | undefined;
function remote() {
  client ??= new S3Client({
    region: process.env.S3_REGION || "us-east-1",
    endpoint: process.env.S3_ENDPOINT || undefined,
    forcePathStyle: Boolean(process.env.S3_ENDPOINT),
    credentials: { accessKeyId: requireEnv("S3_ACCESS_KEY_ID"), secretAccessKey: requireEnv("S3_SECRET_ACCESS_KEY") },
  });
  return client;
}
function bucket() { return requireEnv("S3_BUCKET"); }
function local(key: string) { return join(dataDir, "files", key); }

export async function putObject(key: string, bytes: Buffer) {
  if (production) {
    await remote().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: bytes, ContentType: "application/octet-stream" }));
    return;
  }
  const path = local(key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

export async function readObject(key: string) {
  if (!production) return readFile(local(key));
  const result = await remote().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
  if (!result.Body) throw new Error("Document storage returned an empty object.");
  return Buffer.from(await result.Body.transformToByteArray());
}

export async function deleteObject(key: string) {
  if (!production) return rm(local(key), { force: true });
  await remote().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
}

export async function signedDownload(key: string) {
  return getSignedUrl(remote(), new GetObjectCommand({
    Bucket: bucket(), Key: key, ResponseContentType: "application/octet-stream", ResponseContentDisposition: "attachment",
  }), { expiresIn: 45 });
}
