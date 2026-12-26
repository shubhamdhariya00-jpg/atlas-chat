import { createHash, randomBytes, randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { appUrl, chatModel, production, requireEnv } from "./config";
import { database, postgresPool } from "./db";
import { HttpError, json } from "./http";
import { seedDemo } from "./seed";
import type { Session, Workspace } from "./types";

let instance: ReturnType<typeof buildAuth> | undefined;
function buildAuth() {
  return betterAuth({
    database: postgresPool(),
    baseURL: appUrl,
    secret: requireEnv("BETTER_AUTH_SECRET"),
    emailAndPassword: { enabled: true, minPasswordLength: 12 },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 60 },
  });
}
export function auth() {
  return instance ??= buildAuth();
}

const demoCookie = "atlas-demo";
type User = { id: string; name: string; email: string };

export async function getUser(request: Request): Promise<User | null> {
  if (production) return (await auth().api.getSession({ headers: request.headers }))?.user ?? null;
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)atlas-demo=([\da-f]{64})(?:;|$)/)?.[1];
  if (!token) return null;
  const userId = createHash("sha256").update(token).digest("hex");
  const db = await database();
  const [user] = (await db.query<User>('SELECT id,name,email FROM "user" WHERE id=$1', [userId])).rows;
  return user ?? null;
}

async function provisionWorkspace(userId: string, name: string, seed = false) {
  const id = `personal-${userId}`;
  const db = await database();
  await db.tx(async sql => {
    const [created] = (await sql.query(
      "INSERT INTO workspaces (id,name) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id",
      [id, name],
    )).rows;
    if (!created) return;
    await sql.query("INSERT INTO memberships VALUES ($1,$2,'owner')", [id, userId]);
    if (seed) await seedDemo(sql, id, userId);
  });
}

export async function session(request: Request, create: boolean) {
  let user = await getUser(request);
  let cookie: string | undefined;
  if (!user && !production && create) {
    const token = randomBytes(32).toString("hex");
    const id = createHash("sha256").update(token).digest("hex");
    user = { id, name: "Demo user", email: `${id}@demo.invalid` };
    const db = await database();
    await db.query('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())',
      [id, user.name, user.email]);
    cookie = `${demoCookie}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`;
  }
  const result: Session = { mode: production ? "production" : "demo", model: production ? chatModel : "Mock provider", signedIn: Boolean(user) };
  if (user) {
    await provisionWorkspace(user.id, production ? "Personal workspace" : "Demo workspace", !production);
    const db = await database();
    result.user = { name: user.name, email: production ? user.email : "" };
    result.workspaces = (await db.query<Workspace>(
      "SELECT w.id,w.name,m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=$1 ORDER BY w.created_at",
      [user.id],
    )).rows;
  }
  return json(result, 200, cookie ? { "Set-Cookie": cookie } : {});
}

export async function requireUser(request: Request) {
  const user = await getUser(request);
  if (!user) throw new HttpError(401, "Sign in to continue.");
  return user;
}

export async function requireWorkspace(request: Request) {
  const user = await requireUser(request);
  const db = await database();
  const requested = request.headers.get("x-atlas-workspace") || `personal-${user.id}`;
  const [workspace] = (await db.query<Workspace>(
    "SELECT w.id,w.name,m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=$1 AND w.id=$2",
    [user.id, requested],
  )).rows;
  if (!workspace) throw new HttpError(404, "Workspace not found.");
  return { user, workspace, db };
}

export async function createWorkspace(request: Request, name: string) {
  const user = await requireUser(request);
  const db = await database();
  const id = randomUUID();
  return db.tx(async sql => {
    await sql.query('SELECT id FROM "user" WHERE id=$1 FOR UPDATE', [user.id]);
    const [count] = (await sql.query<{ count: number }>("SELECT count(*)::int FROM memberships WHERE user_id=$1 AND role='owner'", [user.id])).rows;
    if (count.count >= 20) throw new HttpError(429, "You have reached the workspace limit.");
    await sql.query("INSERT INTO workspaces (id,name) VALUES ($1,$2)", [id, name]);
    await sql.query("INSERT INTO memberships VALUES ($1,$2,'owner')", [id, user.id]);
    return { id, name, role: "owner" };
  });
}
