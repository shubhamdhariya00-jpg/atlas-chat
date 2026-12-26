import { auth, createWorkspace, requireUser, requireWorkspace, session } from "../../../lib/auth";
import { production } from "../../../lib/config";
import {
  exportConversation, getConversation, listConversations, removeConversation, streamChat, threadBranches, updateConversation,
} from "../../../lib/conversations";
import { database } from "../../../lib/db";
import { downloadDocument, getCitation, listDocuments, removeDocument, retryDocument, uploadDocument } from "../../../lib/documents";
import { enforceOrigin, HttpError, json, readJson, requireUuid } from "../../../lib/http";
import { searchPassages } from "../../../lib/retrieval";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request, context: { params: Promise<{ path: string[] }> }) {
  try {
    enforceOrigin(request);
    const { path } = await context.params;
    const [resource, item, action, subitem] = path;
    const method = request.method;
    const url = new URL(request.url);
    if (resource === "auth" && production) return await auth().handler(request);
    if (resource === "session" && (method === "GET" || method === "POST")) return await session(request, method === "POST");
    if (resource === "preferences") {
      const user = await requireUser(request);
      const db = await database();
      if (method === "GET") {
        const [saved] = (await db.query("SELECT enabled,instructions FROM preferences WHERE user_id=$1", [user.id])).rows;
        return json(saved ?? { enabled: false, instructions: "" });
      }
      if (method === "DELETE") {
        await db.query("DELETE FROM preferences WHERE user_id=$1", [user.id]);
        return json({ ok: true });
      }
      if (method === "PUT") {
        const body = await readJson(request);
        const instructions = typeof body.instructions === "string" ? body.instructions.trim().slice(0, 1600) : "";
        await db.query(`INSERT INTO preferences (user_id,enabled,instructions) VALUES ($1,$2,$3)
          ON CONFLICT (user_id) DO UPDATE SET enabled=EXCLUDED.enabled,instructions=EXCLUDED.instructions`,
        [user.id, body.enabled === true, instructions]);
        return json({ enabled: body.enabled === true, instructions });
      }
    }
    if (resource === "workspaces" && !item && method === "POST") {
      const body = await readJson(request);
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 70) : "";
      if (!name) throw new HttpError(400, "Enter a workspace name.");
      return json(await createWorkspace(request, name), 201);
    }

    const ctx = await requireWorkspace(request);
    if (resource === "members" && !item) {
      if (ctx.workspace.role === "member") throw new HttpError(403, "Only workspace owners and admins can manage members.");
      if (method === "GET") {
        const { rows } = await ctx.db.query(`SELECT u.email,u.name,m.role FROM memberships m JOIN "user" u ON u.id=m.user_id
          WHERE m.workspace_id=$1 ORDER BY m.role,u.email LIMIT 100`, [ctx.workspace.id]);
        return json(rows);
      }
      if (method === "PUT" || method === "DELETE") {
        const body = await readJson(request);
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
        const role = body.role === "admin" && ctx.workspace.role === "owner" ? "admin" : "member";
        await ctx.db.tx(async sql => {
          await sql.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [ctx.workspace.id]);
          const [target] = (await sql.query<{ id: string; role: string | null }>(
            `SELECT u.id,m.role FROM "user" u LEFT JOIN memberships m ON m.user_id=u.id AND m.workspace_id=$1 WHERE u.email=$2`,
            [ctx.workspace.id, email],
          )).rows;
          if (!target) throw new HttpError(404, "That person needs an Atlas account first.");
          if (target.role === "owner" || (target.role === "admin" && ctx.workspace.role !== "owner")) {
            throw new HttpError(403, "You cannot change this membership.");
          }
          if (method === "DELETE") await sql.query("DELETE FROM memberships WHERE workspace_id=$1 AND user_id=$2", [ctx.workspace.id, target.id]);
          else await sql.query(`INSERT INTO memberships (workspace_id,user_id,role) VALUES ($1,$2,$3)
            ON CONFLICT (workspace_id,user_id) DO UPDATE SET role=EXCLUDED.role`, [ctx.workspace.id, target.id, role]);
        });
        return json({ ok: true });
      }
    }

    if (resource === "chat" && method === "POST") return await streamChat(ctx, await readJson(request), request);
    if (resource === "conversations") {
      if (!item && method === "GET") return json(await listConversations(ctx, url));
      if (item) {
        const id = requireUuid(item);
        if (action === "export" && method === "GET") return await exportConversation(ctx, id);
        if (action === "branches" && subitem && (method === "GET" || method === "PUT")) {
          return json(await threadBranches(ctx, id, requireUuid(subitem), method === "PUT"));
        }
        if (!action && method === "GET") {
          const before = url.searchParams.get("before");
          return json(await getConversation(ctx, id, before ? requireUuid(before) : undefined));
        }
        if (!action && method === "PATCH") return json(await updateConversation(ctx, id, await readJson(request)));
        if (!action && method === "DELETE") {
          await removeConversation(ctx, id);
          return json({ ok: true });
        }
      }
    }
    if (resource === "documents") {
      if (!item && method === "GET") return json(await listDocuments(ctx, url));
      if (!item && method === "POST") return json(await uploadDocument(ctx, request, url), 202);
      if (item === "search" && method === "GET") {
        const query = url.searchParams.get("q")?.slice(0, 300).trim() ?? "";
        return json(query ? await searchPassages(ctx.db, ctx.workspace.id, query, { limit: 15, signal: request.signal }) : []);
      }
      if (item) {
        const id = requireUuid(item);
        if (action === "download" && method === "GET") return await downloadDocument(ctx, id);
        if (action === "versions" && method === "POST") return json(await uploadDocument(ctx, request, url, id), 202);
        if (action === "retry" && method === "POST") {
          await retryDocument(ctx, id);
          return json({ ok: true });
        }
        if (!action && method === "DELETE") {
          await removeDocument(ctx, id);
          return json({ ok: true });
        }
      }
    }
    if (resource === "citations" && item && method === "GET") return json(await getCitation(ctx, requireUuid(item)));
    if (resource === "usage" && method === "GET") {
      const [result] = (await ctx.db.query<{ requests: number; input: number; output: number }>(
        `SELECT count(*)::int AS requests,coalesce(sum(input_tokens),0)::float AS input,
         coalesce(sum(output_tokens),0)::float AS output FROM usage_records WHERE workspace_id=$1 AND created_at>now()-interval '24 hours'`,
        [ctx.workspace.id],
      )).rows;
      const inputRate = Number(process.env.OPENAI_INPUT_USD_PER_MILLION);
      const outputRate = Number(process.env.OPENAI_OUTPUT_USD_PER_MILLION);
      const estimatedUsd = inputRate > 0 && outputRate > 0 ? (result.input * inputRate + result.output * outputRate) / 1e6 : null;
      return json({ ...result, estimatedUsd });
    }
    throw new HttpError(404, "Page not found.");
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error("Atlas API request failed", error instanceof Error ? error.name : "Error");
    return json({ error: "Something went wrong. Try again in a moment." }, 500);
  }
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
