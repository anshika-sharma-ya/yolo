// Per-user document store. With DATABASE_URL set (Neon Postgres): one row per user, locked with SELECT … FOR UPDATE,
// so it works across serverless instances. Without it: one JSON file per user in .data/users/ (local dev).
import { AsyncLocalStorage } from "async_hooks";
import { promises as fs } from "fs";
import path from "path";
import { Client } from "pg";
import type { UserDoc } from "./types";

const safe = (id: string) => {
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(id)) throw new Error("bad user id");
  return id;
};

// ---------- Postgres ----------
const SCHEMA = `CREATE TABLE IF NOT EXISTS yolo_users (id text PRIMARY KEY, doc jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE IF NOT EXISTS yolo_files (id text PRIMARY KEY, user_id text NOT NULL, name text NOT NULL, mime text NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
  CREATE INDEX IF NOT EXISTS yolo_files_user ON yolo_files (user_id);`;
let schemaReady = false;
const usePg = () => !!process.env.DATABASE_URL;

// One connection per call: Cloudflare Workers can't reuse a socket across requests, and Neon's pooler makes connecting cheap.
// Calls made inside withDoc (e.g. saving a generated file) reuse that request's connection and transaction.
const current = new AsyncLocalStorage<Client>();
async function pg<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const open = current.getStore();
  if (open) return fn(open);
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    if (!schemaReady) {
      await c.query(SCHEMA);
      schemaReady = true;
    }
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
  }
}

// ---------- files ----------
const DIR = process.env.YOLO_DATA_DIR ?? path.join(process.cwd(), ".data", "users");
let ready: Promise<unknown> | null = null;
const init = () => (ready ??= fs.mkdir(DIR, { recursive: true }));
const file = (id: string) => path.join(DIR, `${safe(id)}.json`);
const locks = new Map<string, Promise<unknown>>(); // in-process lock per user so two requests never overwrite each other

export async function getDoc(userId: string): Promise<UserDoc | null> {
  if (usePg()) return pg(async (c) => (await c.query("SELECT doc FROM yolo_users WHERE id = $1", [safe(userId)])).rows[0]?.doc ?? null);
  await init();
  try {
    return JSON.parse(await fs.readFile(file(userId), "utf8"));
  } catch {
    return null;
  }
}

/** Read-modify-write one user's document under a lock. `fn` may mutate the doc. */
export async function withDoc<T>(userId: string, fn: (doc: UserDoc) => Promise<T> | T, create?: () => UserDoc): Promise<T> {
  safe(userId);
  if (usePg()) {
    return pg(async (c) => {
      try {
        await c.query("BEGIN");
        const r = await c.query("SELECT doc FROM yolo_users WHERE id = $1 FOR UPDATE", [userId]);
        const doc: UserDoc | undefined = r.rows[0]?.doc ?? create?.();
        if (!doc) throw new Error("no such user");
        const out = await current.run(c, () => fn(doc));
        await c.query("INSERT INTO yolo_users (id, doc) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET doc = $2, updated_at = now()", [userId, JSON.stringify(doc)]);
        await c.query("COMMIT");
        return out;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      }
    });
  }
  await init();
  const prev = locks.get(userId) ?? Promise.resolve();
  const run = prev.then(async () => {
    const doc = (await getDoc(userId)) ?? create?.();
    if (!doc) throw new Error("no such user");
    const out = await fn(doc);
    const tmp = file(userId) + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(doc));
    await fs.rename(tmp, file(userId)); // atomic swap so a crash never leaves half a file
    return out;
  });
  locks.set(userId, run.catch(() => {}));
  return run;
}

export async function deleteDoc(userId: string) {
  if (usePg()) {
    return pg(async (c) => {
      await c.query("DELETE FROM yolo_files WHERE user_id = $1", [safe(userId)]);
      await c.query("DELETE FROM yolo_users WHERE id = $1", [userId]);
    });
  }
  await fs.rm(filesDir(userId), { recursive: true, force: true });
  await fs.rm(file(userId), { force: true });
}

// ---------- generated files (resumes, slides) ----------
export type StoredFile = { id: string; name: string; mime: string; data: Buffer };
const filesDir = (userId: string) => path.join(DIR, "..", "files", safe(userId));

export async function putFile(userId: string, f: Omit<StoredFile, "id">): Promise<string> {
  const id = crypto.randomUUID();
  if (usePg()) {
    await pg((c) => c.query("INSERT INTO yolo_files (id, user_id, name, mime, data) VALUES ($1, $2, $3, $4, $5)", [id, safe(userId), f.name, f.mime, f.data]));
    return id;
  }
  await fs.mkdir(filesDir(userId), { recursive: true });
  await fs.writeFile(path.join(filesDir(userId), id), f.data);
  await fs.writeFile(path.join(filesDir(userId), `${id}.json`), JSON.stringify({ name: f.name, mime: f.mime }));
  return id;
}

/** A user's own file only: another user's id returns null. */
export async function getFile(userId: string, id: string): Promise<StoredFile | null> {
  if (!/^[a-f0-9-]{36}$/.test(id)) return null;
  if (usePg()) {
    const r = await pg((c) => c.query("SELECT name, mime, data FROM yolo_files WHERE id = $1 AND user_id = $2", [id, safe(userId)]));
    return r.rows[0] ? { id, ...r.rows[0] } : null;
  }
  try {
    const meta = JSON.parse(await fs.readFile(path.join(filesDir(userId), `${id}.json`), "utf8"));
    return { id, ...meta, data: await fs.readFile(path.join(filesDir(userId), id)) };
  } catch {
    return null;
  }
}

/** Every user id, for background jobs and the admin view. */
export async function listUserIds(): Promise<string[]> {
  if (usePg()) return pg(async (c) => (await c.query("SELECT id FROM yolo_users ORDER BY updated_at DESC")).rows.map((r) => r.id));
  await init();
  return (await fs.readdir(DIR)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
}
