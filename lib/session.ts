// Who is calling. Every API route goes through here, so one user can never read or change another's data.
import { cookies } from "next/headers";
import { newUserDoc } from "./seed";
import { timingSafeEqual } from "crypto";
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

// Private beta: with YOLO_INVITE_CODES set (comma-separated), new accounts need one of those codes.
const inviteCodes = () => (process.env.YOLO_INVITE_CODES ?? "").split(",").map((c) => c.trim()).filter(Boolean);
export const invitesRequired = () => inviteCodes().length > 0;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const validInvite = (code: string) => inviteCodes().find((c) => same(c.toLowerCase(), code.trim().toLowerCase()));

async function createUser(inviteCode?: string) {
  const id = crypto.randomUUID();
  await withDoc(id, () => {}, () => newUserDoc(id, inviteCode));
  await setCookie(id);
  return id;
}

/** Returns the caller's id. Creates an account on first visit when no invite is needed; otherwise null until they join. */
export async function ensureUser(): Promise<string | null> {
  return (await currentUserId()) ?? (invitesRequired() ? null : createUser());
}

/** Creates an account with an invite code. */
export async function joinWithInvite(code: string): Promise<string | null> {
  const c = validInvite(code);
  return c ? ((await currentUserId()) ?? createUser(c)) : null;
}

export async function signOut() {
  (await cookies()).delete(COOKIE);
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
