// Per-user document store: one JSON file per user in .data/users/.
// shortcut: local files only, swap for Postgres (Neon) before deploying to a serverless host
import { promises as fs } from "fs";
import path from "path";
import type { UserDoc } from "./types";

const DIR = process.env.YOLO_DATA_DIR ?? path.join(process.cwd(), ".data", "users");
let ready: Promise<unknown> | null = null;
const init = () => (ready ??= fs.mkdir(DIR, { recursive: true }));

const safe = (id: string) => {
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(id)) throw new Error("bad user id");
  return id;
};
const file = (id: string) => path.join(DIR, `${safe(id)}.json`);

// in-process lock per user so two requests never overwrite each other
const locks = new Map<string, Promise<unknown>>();

export async function getDoc(userId: string): Promise<UserDoc | null> {
  await init();
  try {
    return JSON.parse(await fs.readFile(file(userId), "utf8"));
  } catch {
    return null;
  }
}

/** Read-modify-write one user's document under a lock. `fn` may mutate the doc. */
export async function withDoc<T>(userId: string, fn: (doc: UserDoc) => Promise<T> | T, create?: () => UserDoc): Promise<T> {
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
