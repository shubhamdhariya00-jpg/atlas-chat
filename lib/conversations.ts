import { randomUUID } from "node:crypto";
import type { requireWorkspace } from "./auth";
import { chatModel, positiveInt, production } from "./config";
import type { Sql } from "./db";
import { cursorParams, HttpError, paginate, requireUuid } from "./http";
import { generate, tokens } from "./model";
import { searchPassages } from "./retrieval";
import type { ChatEvent, Conversation, Message, Source } from "./types";

type Context = Awaited<ReturnType<typeof requireWorkspace>>;
type Thread = Conversation & { head_id: string | null };
const messageFields = "id,parent_id,role,content,status,sources";

export async function listConversations({ db, workspace, user }: Context, url: URL) {
  const [date, id] = cursorParams(url.searchParams.get("cursor"));
  const search = (url.searchParams.get("q") ?? "").slice(0, 160).trim();
  const rows = (await db.query<Conversation>(`
    SELECT id,title,archived,updated_at::text FROM conversations c
     WHERE workspace_id=$1 AND user_id=$2 AND archived=$3
       AND ($4='' OR to_tsvector('simple',title) @@ websearch_to_tsquery('simple',$4) OR EXISTS (
         SELECT 1 FROM messages m WHERE m.conversation_id=c.id
         AND to_tsvector('simple',m.content) @@ websearch_to_tsquery('simple',$4)
       ))
       AND ($5::timestamptz IS NULL OR (updated_at,id)<($5::timestamptz,$6::uuid))
     ORDER BY updated_at DESC,id DESC LIMIT 31`,
    [workspace.id, user.id, url.searchParams.get("archived") === "1", search, date, id],
  )).rows;
  return paginate(rows);
}

async function ownThread(ctx: Context, id: string, sql: Sql = ctx.db, lock = false) {
  const [thread] = (await sql.query<Thread>(
    `SELECT id,title,archived,head_id,updated_at::text FROM conversations WHERE id=$1 AND workspace_id=$2 AND user_id=$3${lock ? " FOR UPDATE" : ""}`,
    [id, ctx.workspace.id, ctx.user.id],
  )).rows;
  if (!thread) throw new HttpError(404, "Conversation not found.");
  return thread;
}

async function branch(sql: Sql, head: string | null, limit = 150) {
  if (!head) return [];
  return (await sql.query<Message>(`
    WITH RECURSIVE path AS (
      SELECT m.*,0 AS depth FROM messages m WHERE id=$1
      UNION ALL
      SELECT m.*,p.depth+1 FROM path p JOIN messages m ON m.id=p.parent_id AND m.conversation_id=p.conversation_id WHERE p.depth+1<$2
    ) SELECT ${messageFields} FROM path ORDER BY depth DESC`, [head, limit],
  )).rows;
}

export async function getConversation(ctx: Context, id: string, before?: string) {
  const thread = await ownThread(ctx, id);
  if (thread.head_id) {
    await ctx.db.query(`UPDATE messages SET status='failed' WHERE id=$1 AND status='streaming'
      AND created_at<now()-interval '5 minutes'`, [thread.head_id]);
  }
  let head = thread.head_id;
  if (before) {
    const [previous] = (await ctx.db.query<{ parent_id: string | null }>(
      "SELECT parent_id FROM messages WHERE conversation_id=$1 AND id=$2", [id, before],
    )).rows;
    if (!previous) throw new HttpError(404, "Message not found.");
    head = previous.parent_id;
  }
  const messages = await branch(ctx.db, head, 60);
  return { thread, messages, before: messages[0]?.parent_id ? messages[0].id : null };
}

export async function exportConversation(ctx: Context, id: string) {
  const thread = await ownThread(ctx, id);
  if (!thread) throw new HttpError(404, "Conversation not found.");
  let streamCursor: [string, string] | undefined;
  const encoder = new TextEncoder();
  let started = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        controller.enqueue(encoder.encode(`{"conversation":${JSON.stringify(thread)},"messages":[`));
        started = true;
        return;
      }
      const rows: (Message & { created_at: string })[] = (await ctx.db.query<Message & { created_at: string }>(
        `SELECT m.id,m.parent_id,m.role,m.content,m.status,m.sources,m.created_at::text
        FROM messages m JOIN conversations c ON c.id=m.conversation_id
        WHERE c.id=$1 AND c.workspace_id=$2 AND c.user_id=$3
        AND ($4::timestamptz IS NULL OR (m.created_at,m.id)>($4::timestamptz,$5::uuid))
        ORDER BY m.created_at,m.id LIMIT 100`,
        [id, ctx.workspace.id, ctx.user.id, streamCursor?.[0] ?? null, streamCursor?.[1] ?? null],
      )).rows;
      if (!rows.length) {
        controller.enqueue(encoder.encode("]}"));
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode((streamCursor ? "," : "") + rows.map(row => JSON.stringify(row)).join(",")));
      const last = rows[rows.length - 1];
      streamCursor = [last.created_at, last.id];
    },
  });
  return new Response(stream, { headers: {
    "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="atlas-conversation.json"', "Cache-Control": "no-store",
  } });
}

export async function updateConversation(ctx: Context, id: string, body: Record<string, unknown>) {
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : null;
  const archived = typeof body.archived === "boolean" ? body.archived : null;
  const [thread] = (await ctx.db.query<Conversation>(
    `UPDATE conversations SET title=COALESCE($4,title),archived=COALESCE($5,archived),updated_at=now()
     WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING id,title,archived,updated_at::text`,
    [id, ctx.workspace.id, ctx.user.id, title || null, archived],
  )).rows;
  if (!thread) throw new HttpError(404, "Conversation not found.");
  return thread;
}

export async function removeConversation(ctx: Context, id: string) {
  const [thread] = (await ctx.db.query(
    "DELETE FROM conversations WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING id",
    [id, ctx.workspace.id, ctx.user.id],
  )).rows;
  if (!thread) throw new HttpError(404, "Conversation not found.");
}

export async function threadBranches(ctx: Context, id: string, messageId: string, change = false) {
  await ownThread(ctx, id);
  const [message] = (await ctx.db.query<Message>(
    `SELECT ${messageFields} FROM messages WHERE id=$1 AND conversation_id=$2`, [messageId, id],
  )).rows;
  if (!message) throw new HttpError(404, "Message not found.");
  if (!change) return (await ctx.db.query<Pick<Message, "id" | "content" | "status">>(
    `SELECT id,left(content,85) AS content,status FROM messages
     WHERE conversation_id=$1 AND parent_id IS NOT DISTINCT FROM $2 AND role=$3
     ORDER BY created_at,id LIMIT 50`, [id, message.parent_id, message.role],
  )).rows;
  return ctx.db.tx(async sql => {
    const thread = await ownThread(ctx, id, sql, true);
    const [pending] = (await sql.query("SELECT id FROM messages WHERE id=$1 AND status='streaming' AND created_at>now()-interval '5 minutes'", [thread.head_id])).rows;
    if (pending) throw new HttpError(409, "Stop the current reply before switching versions.");
    const [leaf] = (await sql.query<{ id: string }>(`
      WITH RECURSIVE chain AS (
        SELECT $1::uuid AS id,0 AS depth
        UNION ALL SELECT child.id,chain.depth+1 FROM chain JOIN LATERAL (
          SELECT id FROM messages WHERE conversation_id=$2 AND parent_id=chain.id ORDER BY created_at DESC,id DESC LIMIT 1
        ) child ON true WHERE chain.depth<500
      ) SELECT id FROM chain ORDER BY depth DESC LIMIT 1`, [messageId, id])).rows;
    await sql.query("UPDATE conversations SET head_id=$2,updated_at=now() WHERE id=$1", [id, leaf.id]);
    return { head: leaf.id };
  });
}

async function prepare(ctx: Context, input: Record<string, unknown>) {
  const { db, workspace, user } = ctx;
  const id = input.conversationId ? requireUuid(input.conversationId) : randomUUID();
  const action = input.action === "edit" || input.action === "regenerate" ? input.action : "send";
  const targetId = action === "send" ? null : requireUuid(input.messageId);
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (action !== "regenerate" && (!text || text.length > 16000 || tokens(text) > 4400)) {
    throw new HttpError(400, "Enter a message of up to 4,400 tokens and 16,000 characters.");
  }
  const assistantId = randomUUID();
  const usageId = randomUUID();
  return db.tx(async sql => {
    if (!input.conversationId) {
      if (action !== "send") throw new HttpError(400, "Start a conversation first.");
      await sql.query("INSERT INTO conversations (id,workspace_id,user_id,title) VALUES ($1,$2,$3,$4)",
        [id, workspace.id, user.id, text.replace(/\s+/g, " ").slice(0, 75)]);
    }
    const thread = await ownThread(ctx, id, sql, true);
    if (thread.archived) throw new HttpError(409, "Restore this conversation to continue.");
    if (thread.head_id) {
      const [pending] = (await sql.query("SELECT id FROM messages WHERE id=$1 AND status='streaming' AND created_at>now()-interval '5 minutes'", [thread.head_id])).rows;
      if (pending) throw new HttpError(409, "A reply is already running in this conversation.");
      await sql.query("UPDATE messages SET status='failed' WHERE id=$1 AND status='streaming'", [thread.head_id]);
    }

    await sql.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [workspace.id]);
    const [usage] = (await sql.query<{ day: number; minute: number }>(
      `SELECT count(*)::int AS day,count(*) FILTER (WHERE created_at>now()-interval '1 minute')::int AS minute
       FROM usage_records WHERE workspace_id=$1 AND created_at>now()-interval '24 hours'`, [workspace.id],
    )).rows;
    if (usage.day >= positiveInt(process.env.ATLAS_DAILY_REQUESTS, 100) || usage.minute >= positiveInt(process.env.ATLAS_REQUESTS_PER_MINUTE, 10)) {
      throw new HttpError(429, "This workspace reached its request limit. Please try again later.");
    }

    let parent = thread.head_id;
    if (targetId) {
      const [target] = (await sql.query<Message>(`SELECT ${messageFields} FROM messages WHERE id=$1 AND conversation_id=$2`, [targetId, id])).rows;
      if (!target || (action === "edit" && target.role !== "user") || (action === "regenerate" && target.role !== "assistant")) {
        throw new HttpError(404, "Message not found.");
      }
      parent = target.parent_id;
    }
    if (action !== "regenerate") {
      const userMessage = randomUUID();
      await sql.query("INSERT INTO messages (id,conversation_id,parent_id,role,content) VALUES ($1,$2,$3,'user',$4)",
        [userMessage, id, parent, text]);
      parent = userMessage;
    }
    await sql.query("INSERT INTO messages (id,conversation_id,parent_id,role,content,status) VALUES ($1,$2,$3,'assistant','','streaming')",
      [assistantId, id, parent]);
    const [conversation] = (await sql.query<Conversation>(
      "UPDATE conversations SET head_id=$2,updated_at=now() WHERE id=$1 RETURNING id,title,archived,updated_at::text", [id, assistantId],
    )).rows;
    await sql.query("INSERT INTO usage_records (id,workspace_id,user_id,model) VALUES ($1,$2,$3,$4)",
      [usageId, workspace.id, user.id, production ? chatModel : "mock"]);
    const history = await branch(sql, parent, 140);
    const [pref] = (await sql.query<{ instructions: string }>("SELECT instructions FROM preferences WHERE user_id=$1 AND enabled", [user.id])).rows;
    return { conversation, history, assistantId, usageId, notes: pref?.instructions ?? "" };
  });
}

export async function streamChat(ctx: Context, input: Record<string, unknown>, request: Request) {
  const documentIds = Array.isArray(input.documentIds) ? [...new Set(input.documentIds.slice(0, 8).map(requireUuid))] : [];
  const library = input.library === true || documentIds.length > 0;
  if (documentIds.length) {
    const [available] = (await ctx.db.query<{ count: number }>(
      "SELECT count(*)::int FROM documents WHERE workspace_id=$1 AND NOT archived AND id=ANY($2::uuid[]) AND current_version_id IS NOT NULL",
      [ctx.workspace.id, documentIds],
    )).rows;
    if (available.count !== documentIds.length) throw new HttpError(409, "A selected document is still processing or is no longer available.");
  }
  const { conversation, history, assistantId, usageId, notes } = await prepare(ctx, input);
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, request.signal]);
  const encoder = new TextEncoder();
  const response = new ReadableStream<Uint8Array>({
    async start(controller) {
      let content = "";
      let sources: Source[] = [];
      let status: Message["status"] = "complete";
      let usage: { input: number; output: number } | undefined;
      const emit = (event: ChatEvent) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      try {
        const reply: Message = { id: assistantId, parent_id: history.at(-1)?.id ?? null, role: "assistant", content: "", sources: [], status: "streaming" };
        emit({ type: "start", conversation, messages: [...history.slice(-59), reply] });
        const query = history.at(-1)?.content ?? "";
        const earlierQuestion = history.slice(0, -1).reverse().find(message => message.role === "user");
        const searchQuery = query.length < 45 && earlierQuestion && /\b(it|that|they|more|those|their|there)\b/i.test(query)
          ? `${query} ${earlierQuestion.content.slice(0, 250)}` : query;
        const excerpts = library ? await searchPassages(ctx.db, ctx.workspace.id, searchQuery, { documentIds, signal }) : [];
        sources = excerpts.map(({ id, name, location }) => ({ id, name, location }));
        emit({ type: "sources", sources });
        for await (const part of generate(history, excerpts, library, notes, signal)) {
          if (part.delta) {
            content += part.delta;
            emit({ type: "delta", text: part.delta });
          }
          if (part.usage) usage = part.usage;
        }
        if (signal.aborted) status = "stopped";
      } catch {
        status = signal.aborted ? "stopped" : "failed";
        if (status === "failed") emit({ type: "error", message: "The reply could not finish. Retry or choose Regenerate." });
      } finally {
        try {
          await ctx.db.tx(async sql => {
            await sql.query("UPDATE messages SET content=$2,status=$3,sources=$4::jsonb WHERE id=$1",
              [assistantId, content, status, JSON.stringify(sources)]);
            if (usage) await sql.query("UPDATE usage_records SET input_tokens=$2,output_tokens=$3 WHERE id=$1",
              [usageId, usage.input, usage.output]);
          });
          emit({ type: "done", status });
        } catch {
          emit({ type: "error", message: "The reply could not be saved. Reopen the conversation and retry." });
        }
        if (!abort.signal.aborted) controller.close();
      }
    },
    cancel() { abort.abort(); },
  });
  return new Response(response, { headers: {
    "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}
