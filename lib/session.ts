// Who is calling. Every API route goes through here, so one user can never read or change another's data.
import { cookies } from "next/headers";
import { newUserDoc } from "./seed";
import { getDoc, withDoc } from "./store";
import type { UserDoc } from "./types";

const COOKIE = "yolo_uid";

async function setCookie(id: string) {
  (await cookies()).set(COOKIE, id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 });
}

export async function currentUserId(): Promise<string | null> {
  const id = (await cookies()).get(COOKIE)?.value;
  return id && (await getDoc(id)) ? id : null;
}

/** Returns the caller's id, creating an account on first visit. */
// shortcut: anyone who opens the app gets an account; invite codes arrive with the private beta (phase 4)
export async function ensureUser(): Promise<string> {
  const existing = await currentUserId();
  if (existing) return existing;
  const id = crypto.randomUUID();
  await withDoc(id, () => {}, () => newUserDoc(id));
  await setCookie(id);
  return id;
}

/** Helper for route handlers: run `fn` against the caller's document, or answer 401. */
export async function withUser<T>(fn: (doc: UserDoc) => Promise<T> | T): Promise<Response> {
  const id = await currentUserId();
  if (!id) return Response.json({ error: "Not signed in" }, { status: 401 });
  try {
    return Response.json(await withDoc(id, fn));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
