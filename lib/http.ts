import { appUrl, production } from "./config";

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function requireUuid(value: unknown) {
  if (typeof value !== "string" || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) {
    throw new HttpError(400, "Invalid identifier.");
  }
  return value;
}

export function enforceOrigin(request: Request) {
  if (["GET", "HEAD"].includes(request.method)) return;
  const origin = request.headers.get("origin");
  const expected = new URL(production ? appUrl : request.url);
  const host = request.headers.get("host");
  // Next can use an internal hostname when constructing its loopback request URL.
  if (!production && host && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) expected.host = host;
  const allowed = expected.origin;
  if (origin && origin !== allowed) throw new HttpError(403, "This request came from a different site.");
  if (request.headers.get("sec-fetch-site") === "cross-site") throw new HttpError(403, "Cross-site request rejected.");
}

export function json(data: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  let data;
  try {
    const reader = request.body?.getReader();
    if (!reader) throw new Error("Missing body");
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 100_000) {
        await reader.cancel();
        throw new HttpError(413, "This request is too large.");
      }
      text += decoder.decode(value, { stream: true });
    }
    data = JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Expected a JSON object.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "Expected a JSON object.");
  return data;
}

export function cursorParams(cursor: string | null): [string | null, string | null] {
  if (!cursor) return [null, null];
  const [date, id] = cursor.split("~");
  if (!Number.isFinite(Date.parse(date))) throw new HttpError(400, "Invalid page cursor.");
  return [date, requireUuid(id)];
}

export function paginate<T extends { id: string; updated_at: string }>(rows: T[], size = 30) {
  const items = rows.slice(0, size);
  const last = items.at(-1);
  return { items, next: rows.length > size && last ? `${last.updated_at}~${last.id}` : null };
}
