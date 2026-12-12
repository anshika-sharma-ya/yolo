// Self-checks for phases 4–5. Run: npm test   (Postgres store test runs when TEST_DATABASE_URL is set)
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.YOLO_DATA_DIR = mkdtempSync(path.join(tmpdir(), "yolo-"));
delete process.env.ANTHROPIC_API_KEY;

const { ctxFor, decide, sendNow, startWorkflow, timing } = await import("./engine");
const { composeEmail, makeBrief, statusOf, upsertApplications } = await import("./features");
const { newUserDoc } = await import("./seed");
timing.backoffMs = [0, 0];
timing.verifyMs = 0;

test("application status heuristics", () => {
  assert.equal(statusOf("Please complete the coding assessment by Sunday"), "assessment");
  assert.equal(statusOf("Could you share your availability for a 30-min chat"), "interview");
  assert.equal(statusOf("We're pleased to offer you the role"), "offer");
  assert.equal(statusOf("Unfortunately we won't be moving forward"), "rejected");
});

test("tracker: scan finds practice applications; upsert never moves backwards", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  const wf = await startWorkflow(ctxFor(doc), "Update my application tracker");
  assert.equal(wf.status, "completed");
  const apps = doc.applications!;
  assert.deepEqual(apps.map((a) => [a.company, a.status]).sort(), [["CodeNest", "assessment"], ["Kite Labs", "interview"]]);

  const kite = apps.find((a) => a.company === "Kite Labs")!;
  upsertApplications(doc, [{ ...kite, status: "applied" }]);
  assert.equal(kite.status, "interview", "an older email can't move it back");
  upsertApplications(doc, [{ ...kite, status: "rejected" }]);
  assert.equal(kite.status, "rejected");
});

test("meeting follow-up: recap to yesterday's attendees waits for approval, then sends", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  doc.mock.events = doc.mock.events.filter((e) => e.id === "e5"); // only yesterday's meeting, so the test doesn't depend on the time of day
  const wf = await startWorkflow(ctxFor(doc), "Follow up on my last meeting");
  assert.equal(wf.kind, "meeting_followup");
  assert.equal(wf.status, "blocked");
  const a = doc.approvals.find((x) => x.status === "pending")!;
  assert.equal(a.target, "aman@example.com");
  await decide(ctxFor(doc), a.id, true);
  assert.equal(wf.status, "completed");
  assert.ok(doc.tasks.some((t) => t.title.startsWith("Action items from")));
});

test("compose: offline draft, then Send goes out verified with a follow-up", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  const d = await composeEmail({ to: "riya@example.com", prompt: "tell her I'm in for the hackathon on Saturday", prefs: [], name: "Ansy" });
  assert.match(d.body, /^Hi Riya,\n\nI'm in for the hackathon/);
  assert.equal(d.subject, "I'm in for the hackathon on Saturday");
  assert.match(d.body, /in for the hackathon/i);
  const wf = await sendNow(ctxFor(doc), { to: "riya@example.com", ...d, followUpDays: 3 });
  assert.equal(wf.status, "completed");
  assert.equal(doc.mock.sent.length, 1);
  assert.ok(doc.activity.some((e) => e.kind === "verify" && e.ok));
  assert.ok(doc.tasks.some((t) => t.check?.to === "riya@example.com"));
  await assert.rejects(sendNow(ctxFor(doc), { to: "x@y.co\nBcc: evil@z.co", subject: "s", body: "b" }));
});

test("daily brief: counts what matters today", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  doc.tasks.push({ id: "t", title: "Submit report", due: new Date().toISOString(), done: false, source: "user" });
  const b = await makeBrief(doc, doc.mock.inbox, doc.mock.events);
  assert.equal(b.emails.length, 3);
  assert.deepEqual(b.due.map((t) => t.title), ["Submit report"]);
  assert.match(b.headline, /^Today: /);
});

test("invite codes gate new accounts", async () => {
  process.env.YOLO_INVITE_CODES = "early-bird-7f3a, friends42";
  const { invitesRequired, validInvite } = await import("./session");
  assert.equal(invitesRequired(), true);
  assert.equal(validInvite(" EARLY-bird-7f3a "), "early-bird-7f3a");
  assert.equal(validInvite("early-bird"), undefined);
  delete process.env.YOLO_INVITE_CODES;
  assert.equal(invitesRequired(), false);
});

test("file store: list, update, delete", async () => {
  const { deleteDoc, getDoc, listUserIds, withDoc } = await import("./store");
  const id = crypto.randomUUID();
  await withDoc(id, () => {}, () => newUserDoc(id));
  await Promise.all(Array.from({ length: 10 }, () => withDoc(id, (d) => void d.feedback.push({ id: "f", at: "", rating: 5, text: "" }))));
  assert.equal((await getDoc(id))!.feedback.length, 10, "concurrent writes all kept");
  assert.ok((await listUserIds()).includes(id));
  await deleteDoc(id);
  assert.equal(await getDoc(id), null);
});

test("postgres store: same behaviour", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const { deleteDoc, getDoc, listUserIds, withDoc } = await import("./store");
  const id = crypto.randomUUID();
  await withDoc(id, () => {}, () => newUserDoc(id));
  for (let i = 0; i < 5; i++) await withDoc(id, (d) => void d.feedback.push({ id: String(i), at: "", rating: 4, text: "" }));
  await assert.rejects(withDoc(id, () => { throw new Error("boom"); }));
  assert.equal((await getDoc(id))!.feedback.length, 5, "a failed update rolls back");
  assert.ok((await listUserIds()).includes(id));
  await assert.rejects(withDoc(crypto.randomUUID(), () => {}), /no such user/);
  await deleteDoc(id);
  assert.equal(await getDoc(id), null);
  delete process.env.DATABASE_URL;
});
