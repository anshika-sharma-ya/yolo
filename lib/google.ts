// Google OAuth + the handful of Gmail and Calendar REST calls yolo needs. Plain fetch, no SDK.
// Tokens are stored AES-256-GCM encrypted inside the user's document (doc.google.enc).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import type { CalEvent, Email, UserDoc } from "./types";

export const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose", // drafts + send
  "https://www.googleapis.com/auth/calendar.events",
];

export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.YOLO_SECRET);
export const redirectUri = (origin: string) => `${process.env.APP_URL ?? origin}/api/google/callback`;

// ---------- token encryption ----------
const key = () => {
  const s = process.env.YOLO_SECRET;
  if (!s || s.length < 32) throw new Error("YOLO_SECRET must be set (32+ characters) to store Google tokens");
  return createHash("sha256").update(s).digest();
};
export function seal(data: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
}
export function open<T>(sealed: string): T {
  const [iv, tag, body] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString("utf8"));
}

type Tokens = { access_token: string; refresh_token?: string; expires_at: number };

// ---------- errors: `transient` tells the engine whether a retry can help ----------
export class ApiError extends Error {
  constructor(message: string, public status: number, public transient: boolean) {
    super(message);
  }
}
export const isTransient = (e: unknown) => e instanceof ApiError ? e.transient : e instanceof TypeError; // fetch throws TypeError on network failure

// ---------- OAuth ----------
export function authUrl(origin: string, state: string) {
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(origin),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent", // always get a refresh token
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenCall(params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, ...params }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(`Google sign-in failed: ${j.error_description ?? j.error ?? res.status}`, res.status, res.status >= 500);
  return j as { access_token: string; refresh_token?: string; expires_in: number; id_token?: string; scope?: string };
}

/** Finishes the OAuth flow and stores the encrypted tokens on the user's doc. */
export async function connect(doc: UserDoc, code: string, origin: string) {
  const t = await tokenCall({ code, grant_type: "authorization_code", redirect_uri: redirectUri(origin) });
  const missing = SCOPES.filter((s) => s.startsWith("https") && !t.scope?.split(" ").includes(s));
  if (missing.length) throw new Error("Please allow Gmail and Calendar access so yolo can help with them.");
  if (!t.refresh_token) throw new Error("Google didn't return a refresh token. Remove yolo at myaccount.google.com/permissions and connect again.");
  // id_token comes straight from Google's token endpoint over TLS, so its payload can be read without re-verifying
  const email = t.id_token ? JSON.parse(Buffer.from(t.id_token.split(".")[1], "base64url").toString()).email : undefined;
  doc.google = { enc: seal({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + t.expires_in * 1000 } satisfies Tokens), email };
}

export async function disconnect(doc: UserDoc) {
  if (!doc.google) return;
  const t = open<Tokens>(doc.google.enc);
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.refresh_token ?? t.access_token)}`, { method: "POST" }).catch(() => {});
  delete doc.google;
}

// ---------- client ----------
export type Google = ReturnType<typeof googleFor>;

export function googleFor(doc: UserDoc) {
  async function token() {
    let t = open<Tokens>(doc.google!.enc);
    if (t.expires_at - 60_000 > Date.now()) return t.access_token;
    try {
      const r = await tokenCall({ grant_type: "refresh_token", refresh_token: t.refresh_token! });
      t = { ...t, access_token: r.access_token, expires_at: Date.now() + r.expires_in * 1000 };
    } catch (e) {
      if ((e as ApiError).status === 400) delete doc.google; // refresh token revoked: drop the connection so the user can reconnect
      throw e;
    }
    doc.google = { ...doc.google!, enc: seal(t) };
    return t.access_token;
  }

  async function call<T>(url: string, init: RequestInit = {}, ok404 = false): Promise<T | null> {
    const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json", ...init.headers } });
    if (ok404 && res.status === 404) return null;
    const j = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(`Google ${res.status}: ${j.error?.message ?? res.statusText}`, res.status, res.status === 429 || res.status >= 500);
    return j as T;
  }
  const G = "https://gmail.googleapis.com/gmail/v1/users/me";
  const C = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

  type Msg = { id: string; threadId: string; labelIds?: string[]; snippet: string; internalDate: string; payload: { headers: { name: string; value: string }[] } };
  const header = (m: Msg, n: string) => m.payload.headers.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value ?? "";
  const getMsg = (id: string, headers = ["From", "Subject", "Date", "Message-ID"]) =>
    call<Msg>(`${G}/messages/${id}?format=metadata&${headers.map((h) => `metadataHeaders=${h}`).join("&")}`, {}, true);

  type GEvent = { id: string; summary?: string; start: { dateTime?: string; date?: string }; end: { dateTime?: string; date?: string }; attendees?: { email: string }[]; status?: string };
  const toEvent = (e: GEvent): CalEvent => ({
    id: e.id,
    title: e.summary ?? "(no title)",
    start: new Date(e.start.dateTime ?? e.start.date!).toISOString(),
    end: new Date(e.end.dateTime ?? e.end.date!).toISOString(),
    attendees: e.attendees?.map((a) => a.email),
  });

  /** The latest message's Message-ID in a thread, so a reply threads correctly in every mail client. */
  async function replyHeaders(threadId: string) {
    const t = await call<{ messages: Msg[] }>(`${G}/threads/${threadId}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`, {}, true);
    const last = t?.messages.at(-1);
    if (!last) return {};
    const mid = header(last, "Message-ID");
    return mid ? { inReplyTo: mid, references: `${header(last, "References")} ${mid}`.trim() } : {};
  }

  return {
    email: doc.google?.email,

    async searchMail(query: string, max: number): Promise<Email[]> {
      const list = await call<{ messages?: { id: string }[] }>(`${G}/messages?${new URLSearchParams({ q: query, maxResults: String(max) })}`);
      const msgs = await Promise.all((list?.messages ?? []).map((m) => getMsg(m.id)));
      return msgs.filter((m): m is Msg => !!m).map((m) => ({
        id: m.id,
        threadId: m.threadId,
        from: header(m, "From"),
        subject: header(m, "Subject"),
        snippet: m.snippet,
        date: new Date(Number(m.internalDate)).toISOString(),
        important: !!m.labelIds?.includes("IMPORTANT"),
      }));
    },

    async draft(m: MailArgs & { files?: Attachment[] }) {
      const raw = buildMime({ ...m, ...(m.threadId ? await replyHeaders(m.threadId) : {}) });
      const r = await call<{ id: string }>(`${G}/drafts`, { method: "POST", body: JSON.stringify({ message: { raw, threadId: m.threadId } }) });
      return r!.id;
    },

    async send(m: MailArgs & { files?: Attachment[] }) {
      const raw = buildMime({ ...m, ...(m.threadId ? await replyHeaders(m.threadId) : {}) });
      const r = await call<{ id: string }>(`${G}/messages/send`, { method: "POST", body: JSON.stringify({ raw, threadId: m.threadId }) });
      return r!.id;
    },

    /** True when Gmail has this message in Sent. */
    async isSent(messageId: string) {
      const m = await getMsg(messageId, []);
      return !!m?.labelIds?.includes("SENT");
    },

    async listEvents(from: Date, to: Date): Promise<CalEvent[]> {
      const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "100" });
      const r = await call<{ items: GEvent[] }>(`${C}?${q}`);
      return (r?.items ?? []).filter((e) => e.status !== "cancelled").map(toEvent);
    },

    async getEvent(id: string) {
      const e = await call<GEvent>(`${C}/${encodeURIComponent(id)}`, {}, true);
      return e && e.status !== "cancelled" ? toEvent(e) : null;
    },

    /** `id` is chosen by us so a retried create can't make a duplicate: Google answers 409 for an id it already has. */
    async createEvent(id: string, a: { title: string; start: string; end: string; attendees?: string[] }) {
      try {
        await call(`${C}?sendUpdates=${a.attendees?.length ? "all" : "none"}`, {
          method: "POST",
          body: JSON.stringify({ id, summary: a.title, start: { dateTime: a.start }, end: { dateTime: a.end }, attendees: a.attendees?.map((email) => ({ email })) }),
        });
      } catch (e) {
        if ((e as ApiError).status !== 409) throw e;
      }
      return id;
    },

    async moveEvent(id: string, start: string, end: string) {
      await call(`${C}/${encodeURIComponent(id)}?sendUpdates=all`, { method: "PATCH", body: JSON.stringify({ start: { dateTime: start }, end: { dateTime: end } }) });
      return id;
    },
  };
}

// ---------- MIME ----------
export type MailArgs = { to: string; subject: string; body: string; threadId?: string };
export type Attachment = { name: string; mime: string; data: Buffer };

const noCRLF = (s: string) => {
  if (/[\r\n]/.test(s)) throw new Error("Email headers can't contain line breaks");
  return s;
};
const encWord = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`);

/** RFC 2822 message, base64url-encoded the way Gmail's API wants it. */
const b64 = (d: Buffer | string) => Buffer.from(d).toString("base64").replace(/.{76}/g, "$&\r\n");

export function buildMime(m: MailArgs & { inReplyTo?: string; references?: string; files?: Attachment[] }) {
  const head = [
    `To: ${noCRLF(m.to)}`,
    `Subject: ${encWord(noCRLF(m.subject))}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${noCRLF(m.inReplyTo)}`, `References: ${noCRLF(m.references ?? m.inReplyTo)}`] : []),
    "MIME-Version: 1.0",
  ];
  const text = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(m.body)];
  if (!m.files?.length) return Buffer.from([...head, ...text].join("\r\n")).toString("base64url");
  const boundary = `yolo_${crypto.randomUUID()}`;
  const parts = m.files.map((f) => {
    const name = encWord(noCRLF(f.name).replace(/"/g, ""));
    return [`Content-Type: ${noCRLF(f.mime)}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", b64(f.data)].join("\r\n");
  });
  const body = [`--${boundary}`, text.join("\r\n"), ...parts.flatMap((p) => [`--${boundary}`, p]), `--${boundary}--`, ""];
  return Buffer.from([...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, "", ...body].join("\r\n")).toString("base64url");
}

/** Google Calendar event ids: base32hex (a–v, 0–9), 5–1024 chars. A UUID without dashes qualifies. */
export const eventIdFor = (stepId: string) => `ev${stepId.toLowerCase().replace(/[^a-v0-9]/g, "")}`;
