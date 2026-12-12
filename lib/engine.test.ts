// Self-checks for phases 2–3. Run: npm test
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { control, ctxFor, decide, startWorkflow, sweepFollowUps, timing } from "./engine";
import { ApiError, buildMime, eventIdFor, googleFor, open, seal } from "./google";
import { newUserDoc } from "./seed";
import { TOOLS } from "./tools";
import type { UserDoc } from "./types";

process.env.YOLO_SECRET = "test-secret-test-secret-test-secret!";
process.env.GOOGLE_CLIENT_ID = "cid";
process.env.GOOGLE_CLIENT_SECRET = "csecret";
delete process.env.ANTHROPIC_API_KEY;
timing.backoffMs = [0, 0];
timing.verifyMs = 0;

const realRun = { move: TOOLS["calendar.move"].run, send: TOOLS["gmail.send"].run, verify: TOOLS["gmail.send"].verify };
beforeEach(() => {
  TOOLS["calendar.move"].run = realRun.move;
  TOOLS["gmail.send"].run = realRun.send;
  TOOLS["gmail.send"].verify = realRun.verify;
});

async function approveAll(doc: UserDoc) {
  for (let a; (a = doc.approvals.find((x) => x.status === "pending")); ) await decide(ctxFor(doc), a.id, true);
}

test("tokens round-trip and tampering is detected", () => {
  const s = seal({ a: 1 });
  assert.deepEqual(open(s), { a: 1 });
  const [iv, tag, body] = s.split(".");
  const flipped = Buffer.from(body, "base64url");
  flipped[0] ^= 1; // change one byte of the ciphertext
  assert.throws(() => open([iv, tag, flipped.toString("base64url")].join(".")));
});

test("MIME: UTF-8 subject, reply headers, no header injection", () => {
  const raw = Buffer.from(buildMime({ to: "a@b.co", subject: "Re: Привет", body: "hi", inReplyTo: "<x@y>" }), "base64url").toString();
  assert.match(raw, /^To: a@b.co\r\nSubject: =\?UTF-8\?B\?/);
  assert.match(raw, /In-Reply-To: <x@y>\r\nReferences: <x@y>/);
  assert.throws(() => buildMime({ to: "a@b.co\r\nBcc: evil@x.com", subject: "s", body: "b" }));
  assert.equal(TOOLS["gmail.send"].args.safeParse({ to: "a@b.co", subject: "x\nBcc: e@x", body: "" }).success, false);
});

test("calendar event ids are valid base32hex", () => {
  assert.match(eventIdFor(crypto.randomUUID()), /^[a-v0-9]{5,1024}$/);
});

test("practice loop: plan → approve → verify → follow-up → reply closes it", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  const wf = await startWorkflow(ctxFor(doc), "Prep me for tomorrow and handle important emails");
  assert.equal(wf.status, "blocked");
  await approveAll(doc);
  assert.equal(wf.status, "completed", JSON.stringify(wf.steps.map((s) => [s.tool, s.status, s.error])));
  assert.ok(doc.activity.some((e) => e.kind === "verify" && e.ok));
  assert.equal(doc.mock.sent.length, 2);

  const fu = doc.tasks.find((t) => t.source === "followup");
  assert.ok(fu?.check?.to === "careers@kitelabs.example", "follow-up only for the email that asked for something");
  await sweepFollowUps(ctxFor(doc), 0);
  assert.equal(fu.done, false);
  await new Promise((r) => setTimeout(r, 5)); // the reply arrives after the email was sent
  doc.mock.inbox.push({ id: "r", threadId: "t2", from: "HR <careers@kitelabs.example>", subject: "Re", snippet: "Thursday works", date: new Date().toISOString(), important: true });
  await sweepFollowUps(ctxFor(doc), 0);
  assert.equal(fu.done, true);
});

test("overdue follow-up without a reply notifies once", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  doc.tasks.push({ id: "f", title: "x", done: false, source: "followup", due: new Date(Date.now() - 1000).toISOString(), check: { to: "nobody@x.com", after: new Date().toISOString() } });
  await sweepFollowUps(ctxFor(doc), 0);
  await sweepFollowUps(ctxFor(doc), 0);
  assert.equal(doc.tasks[0].notified, true);
  assert.equal(doc.activity.filter((e) => e.kind === "followup").length, 1);
});

test("transient calendar error is retried; transient send error is not", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  let moves = 0;
  TOOLS["calendar.move"].run = async (ctx, a) => (++moves === 1 ? Promise.reject(new ApiError("503", 503, true)) : realRun.move(ctx, a));
  let sends = 0;
  TOOLS["gmail.send"].run = async () => {
    sends++;
    throw new ApiError("Google 503", 503, true);
  };
  const wf = await startWorkflow(ctxFor(doc), "Prep me for tomorrow and handle important emails");
  await approveAll(doc);
  assert.equal(sends, 1, "a send that may have gone through is never retried automatically");
  assert.equal(wf.status, "failed");
  assert.match(wf.steps.find((s) => s.status === "failed")!.error!, /check your Sent folder/);

  // user retries: needs a fresh OK, then it goes through
  TOOLS["gmail.send"].run = realRun.send;
  await control(ctxFor(doc), wf.id, "retry");
  assert.equal(wf.status, "blocked");
  await approveAll(doc);
  assert.equal(wf.status, "completed");
  assert.equal(moves, 2, "calendar move retried once after a 503");
});

test("failed verification: retry re-checks without sending again", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  let checks = 0;
  TOOLS["gmail.send"].verify = async () => ++checks > 3; // invisible for the first 3 checks
  const wf = await startWorkflow(ctxFor(doc), "Prep me for tomorrow and handle important emails");
  await approveAll(doc);
  assert.equal(wf.status, "failed");
  assert.equal(doc.mock.sent.length, 1);
  await control(ctxFor(doc), wf.id, "retry");
  await approveAll(doc);
  assert.equal(wf.status, "completed");
  assert.equal(doc.mock.sent.length, 2, "first email sent once, second once");
});

test("cancel rejects pending approvals", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  const wf = await startWorkflow(ctxFor(doc), "Fix my calendar clashes");
  await control(ctxFor(doc), wf.id, "cancel");
  assert.equal(wf.status, "cancelled");
  assert.equal(doc.approvals.filter((a) => a.status === "pending").length, 0);
});

test("Google client: refresh, threaded send, idempotent create, sent check", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  doc.google = { enc: seal({ access_token: "old", refresh_token: "r", expires_at: 0 }), email: "me@x.com" };
  const calls: { url: string; init?: RequestInit }[] = [];
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes("oauth2.googleapis.com/token")) return reply({ access_token: "new", expires_in: 3600 });
    if (url.includes("/threads/")) return reply({ messages: [{ payload: { headers: [{ name: "Message-ID", value: "<m1@x>" }] } }] });
    if (url.endsWith("/messages/send")) return reply({ id: "sent1" });
    if (url.includes("/messages/sent1")) return reply({ id: "sent1", labelIds: ["SENT"], payload: { headers: [] } });
    if (url.includes("/events?")) return reply({ error: { message: "dup" } }, 409);
    return reply({}, 404);
  }) as typeof fetch;

  const g = googleFor(doc);
  assert.equal(await g.send({ to: "a@b.co", subject: "Re: hi", body: "yo", threadId: "t1" }), "sent1");
  assert.equal((open<{ access_token: string }>(doc.google.enc)).access_token, "new", "refreshed token is stored encrypted");
  const sent = calls.find((c) => c.url.endsWith("/messages/send"))!;
  assert.equal((sent.init!.headers as Record<string, string>).authorization, "Bearer new");
  const body = JSON.parse(sent.init!.body as string);
  assert.equal(body.threadId, "t1");
  assert.match(Buffer.from(body.raw, "base64url").toString(), /In-Reply-To: <m1@x>/);
  assert.equal(await g.isSent("sent1"), true);
  assert.equal(await g.createEvent("evabc12", { title: "x", start: "2026-12-13T10:00:00+05:30", end: "2026-12-13T11:00:00+05:30" }), "evabc12");
  assert.equal(calls.filter((c) => c.url.includes("oauth2")).length, 1, "token refreshed once, then reused");
});
