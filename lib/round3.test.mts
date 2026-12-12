// Self-checks for Gemini fallback, rewards, money & deadlines, making files, scheduled sends, WhatsApp, replies.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";

process.env.YOLO_DATA_DIR = path.join(mkdtempSync(path.join(tmpdir(), "yolo-")), "users");
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GEMINI_API_KEY;

const { askAI, aiName, toGeminiSchema, toStrictSchema } = await import("./ai");
const { ctxFor, decide, runDue, startWorkflow, timing } = await import("./engine");
const { smartReplies } = await import("./features");
const { buildMime } = await import("./google");
const { parseDay } = await import("./money");
const { award, unaward } = await import("./rewards");
const { newUserDoc } = await import("./seed");
const { whenOf } = await import("./workflows");
timing.backoffMs = [0, 0];
timing.verifyMs = 0;

test("AI: Claude first, then Gemini, then none", () => {
  assert.equal(aiName(), null);
  process.env.GEMINI_API_KEY = "g";
  assert.equal(aiName(), "gemini");
  process.env.ANTHROPIC_API_KEY = "a";
  assert.equal(aiName(), "claude");
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GEMINI_API_KEY;
});

test("Gemini: nullable becomes a type array; request shape; answer validated", async () => {
  const S = z.object({ a: z.string(), b: z.string().nullable() });
  const js = toGeminiSchema(z.toJSONSchema(S)) as { properties: { b: { type: string[] } }; $schema?: string };
  assert.deepEqual(js.properties.b.type, ["string", "null"]);
  assert.equal(js.$schema, undefined);

  process.env.GEMINI_API_KEY = "test-key";
  const real = globalThis.fetch;
  let sent: { url: string; init: RequestInit } | null = null;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent = { url, init };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"a":"hi","b":null}' }] } }] }));
  }) as typeof fetch;
  try {
    assert.deepEqual(await askAI(S, "sys", "user"), { a: "hi", b: null });
    assert.match(sent!.url, /models\/gemini-3\.8-flash:generateContent$/);
    assert.equal((sent!.init.headers as Record<string, string>)["x-goog-api-key"], "test-key");
    const body = JSON.parse(sent!.init.body as string);
    assert.equal(body.generationConfig.responseFormat.text.mimeType, "APPLICATION_JSON");
    globalThis.fetch = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"a":5}' }] } }] }))) as typeof fetch;
    await assert.rejects(askAI(S, "s", "u"), /expected shape/);
  } finally {
    globalThis.fetch = real;
    delete process.env.GEMINI_API_KEY;
  }
});

test("rewards: points, streak across days, badges once, no farming", () => {
  const doc = newUserDoc(crypto.randomUUID());
  const d1 = new Date("2026-12-10T10:00:00+05:30"), d2 = new Date("2026-12-11T10:00:00+05:30"), d3 = new Date("2026-12-12T10:00:00+05:30");
  assert.deepEqual(award(doc, "workflow", d1).map((b) => b.id), ["first"]);
  award(doc, "task", d2);
  const fresh = award(doc, "task", d3);
  assert.equal(doc.rewards!.streak, 3);
  assert.deepEqual(fresh.map((b) => b.id), ["streak3"]);
  assert.equal(doc.rewards!.points, 20);
  unaward(doc, "task");
  assert.equal(doc.rewards!.points, 15);
  award(doc, "task", new Date("2026-12-15T10:00:00+05:30"));
  assert.equal(doc.rewards!.streak, 1, "a missed day resets the streak");
});

test("money: dates, kinds, manage links, one reminder each", async () => {
  const now = new Date("2026-12-12T10:00:00+05:30");
  assert.equal(new Date(parseDay("closes on 18 Dec", now)!).getDate(), 18);
  assert.equal(new Date(parseDay("renews January 3", now)!).getFullYear(), 2027);
  assert.equal(parseDay("no date here", now), undefined);

  const doc = newUserDoc(crypto.randomUUID());
  const wf = await startWorkflow(ctxFor(doc), "Check my returns, renewals and bills");
  assert.equal(wf.status, "completed");
  const byKind = Object.fromEntries(doc.money!.map((m) => [m.kind, m]));
  assert.equal(byKind.order.merchant, "Amazon.in");
  assert.match(byKind.order.manageUrl!, /amazon\.in/);
  assert.match(byKind.subscription.manageUrl!, /netflix\.com\/cancelplan/);
  assert.equal(byKind.subscription.amount, "₹499");
  assert.equal(byKind.bill.amount, "₹18,000");
  const reminders = doc.tasks.filter((t) => t.moneyId);
  assert.equal(reminders.length, 3);
  await startWorkflow(ctxFor(doc), "Check my returns, renewals and bills");
  assert.equal(doc.tasks.filter((t) => t.moneyId).length, 3, "re-scanning doesn't duplicate reminders");
});

test("offline time parsing", () => {
  const now = new Date(2026, 11, 12, 10, 0);
  const t = new Date(whenOf("send it tomorrow 9am", now)!);
  assert.deepEqual([t.getDate(), t.getHours()], [13, 9]);
  const p = new Date(whenOf("at 5:30 pm", now)!);
  assert.deepEqual([p.getDate(), p.getHours(), p.getMinutes()], [12, 17, 30]);
  assert.equal(new Date(whenOf("day after tomorrow", now)!).getDate(), 14);
  assert.equal(whenOf("no time", now), undefined);
});

test("make resume → email it with the file, scheduled, then sent when due", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  const wf = await startWorkflow(ctxFor(doc), "Make my resume: B.Tech CSE 2027; React and Node; intern at Kite Labs. Email it to hr@kitelabs.example tomorrow 9am");
  assert.deepEqual(wf.steps.map((s) => s.tool), ["docs.resume", "gmail.send", "calendar.create"]);
  const file = wf.steps[0].result as { fileId: string; name: string };
  assert.match(file.name, /resume\.docx$/);
  const a = doc.approvals.find((x) => x.status === "pending")!;
  assert.equal(a.title, "Schedule email");
  assert.match(a.preview, /📎 1 attachment/);
  assert.deepEqual(wf.steps[1].args.attachments, [file.fileId], "@files resolved to the made file");

  await decide(ctxFor(doc), a.id, true);
  assert.equal(wf.status, "scheduled");
  assert.equal(doc.mock.sent.length, 0, "nothing goes out before the time");
  await runDue(ctxFor(doc));
  assert.equal(doc.mock.sent.length, 0);

  wf.steps[1].args.sendAt = new Date(Date.now() - 1000).toISOString(); // pretend it's tomorrow 9am
  await runDue(ctxFor(doc));
  assert.equal(doc.mock.sent.length, 1);
  assert.deepEqual(doc.mock.sent[0].files, [file.name]);
  assert.equal(wf.steps[2].status, "waiting_approval", "the calendar reminder still asks first");
});

test("slides are a real .pptx; WhatsApp gives a wa.me link", async () => {
  const doc = newUserDoc(crypto.randomUUID());
  const wf = await startWorkflow(ctxFor(doc), "Make a 5 slides ppt on climate change, causes, effects and solutions");
  const out = wf.steps[0].result as { fileId: string; name: string };
  const { getFile } = await import("./store");
  const f = (await getFile(doc.user.id, out.fileId))!;
  assert.equal(f.data.subarray(0, 2).toString(), "PK", "pptx is a zip");
  assert.equal(await getFile(crypto.randomUUID(), out.fileId), null, "another user can't read it");

  const w = await startWorkflow(ctxFor(doc), "WhatsApp Riya on 98765 43210 saying I'll reach by 6");
  const link = (w.steps[0].result as { link: string }).link;
  assert.equal(link, `https://wa.me/919876543210?text=${encodeURIComponent("I'll reach by 6")}`);
});

test("MIME with an attachment", () => {
  const raw = Buffer.from(buildMime({ to: "a@b.co", subject: "Resume", body: "hi", files: [{ name: "me.docx", mime: "application/x", data: Buffer.from("xyz") }] }), "base64url").toString();
  assert.match(raw, /Content-Type: multipart\/mixed; boundary="yolo_/);
  assert.match(raw, /filename="me.docx"/);
  assert.match(raw, new RegExp(Buffer.from("xyz").toString("base64")));
});

test("smart replies offline", async () => {
  const r = await smartReplies({ id: "1", threadId: "t", from: "HR", subject: "chat?", snippet: "share your availability", date: "", important: true }, []);
  assert.equal(r.length, 3);
});

test("AI failure (e.g. Gemini free tier refused) falls back to built-in rules everywhere", async () => {
  process.env.GEMINI_API_KEY = "k";
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "The Gemini API free tier is not available for this project." } }), { status: 403 })) as typeof fetch;
  const warn = console.warn;
  console.warn = () => {};
  try {
    const doc = newUserDoc(crypto.randomUUID());
    const wf = await startWorkflow(ctxFor(doc), "Check my returns, renewals and bills");
    assert.equal(wf.status, "completed", "built-in plan ran");
    assert.ok(doc.money!.length >= 3, "money scan used the offline extractor");
    assert.ok(doc.activity.some((e) => /AI unavailable, used a built-in plan: Gemini 403/.test(e.message)));
    const { composeEmail } = await import("./features");
    const d = await composeEmail({ to: "riya@example.com", prompt: "tell her I'm in", prefs: [] });
    assert.match(d.body, /^Hi Riya/);
  } finally {
    globalThis.fetch = real;
    console.warn = warn;
    delete process.env.GEMINI_API_KEY;
  }
});

test("Groq: strict schema, request shape, and falling through a failing Gemini", async () => {
  const S = z.object({ a: z.string(), b: z.string().nullable(), list: z.array(z.object({ x: z.number() })).max(3) });
  const js = toStrictSchema(z.toJSONSchema(S)) as Record<string, any>;
  assert.deepEqual(js.required, ["a", "b", "list"]);
  assert.equal(js.additionalProperties, false);
  assert.equal(js.properties.list.maxItems, undefined);
  assert.equal(js.properties.list.items.additionalProperties, false);

  process.env.GEMINI_API_KEY = "g";
  process.env.GROQ_API_KEY = "q";
  assert.equal(aiName(), "groq", "Groq comes before Gemini");
  const real = globalThis.fetch;
  const hosts: string[] = [];
  let body: any;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    hosts.push(new URL(url).host);
    if (url.includes("groq")) {
      body = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"a":"hi","b":null,"list":[]}' } }] }));
    }
    return new Response(JSON.stringify({ error: { message: "free tier not available" } }), { status: 403 });
  }) as typeof fetch;
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(await askAI(S, "s", "u"), { a: "hi", b: null, list: [] });
    assert.equal(body.response_format.json_schema.strict, true);
    assert.equal(body.model, "openai/gpt-oss-120b");
    assert.deepEqual(hosts, ["api.groq.com"], "Gemini is not called when Groq works");
    hosts.length = 0;
    globalThis.fetch = (async (url: string) => {
      hosts.push(new URL(url).host);
      return url.includes("groq")
        ? new Response(JSON.stringify({ error: { message: "down" } }), { status: 503 })
        : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"a":"g","b":null,"list":[]}' }] } }] }));
    }) as typeof fetch;
    assert.equal((await askAI(S, "s", "u")).a, "g", "falls through to Gemini when Groq fails");
    assert.deepEqual(hosts, ["api.groq.com", "generativelanguage.googleapis.com"]);
  } finally {
    globalThis.fetch = real;
    console.warn = warn;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
  }
});

test("planner drops calendar steps the AI put in the past, and tells it the local time", async () => {
  process.env.GROQ_API_KEY = "q";
  const real = globalThis.fetch;
  let prompt = "";
  const past = new Date(Date.now() - 3 * 3600e3).toISOString(), future = new Date(Date.now() + 26 * 3600e3).toISOString();
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    prompt = JSON.parse(init.body as string).messages[1].content;
    const step = (start: string, d: string) => ({ tool: "calendar.create", description: d, args_json: JSON.stringify({ title: d, start, end: new Date(Date.parse(start) + 3600e3).toISOString() }) });
    const content = JSON.stringify({ title: "Plan", summary: "s", kind: "weekly_plan", question: null, steps: [step(past, "Study (past)"), step(future, "Study (tomorrow)")] });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  }) as typeof fetch;
  try {
    const doc = newUserDoc(crypto.randomUUID());
    const wf = await startWorkflow(ctxFor(doc), "Plan my week around my exam");
    assert.deepEqual(wf.steps.map((s) => s.description), ["Study (tomorrow)"]);
    assert.ok(doc.activity.some((e) => /was in the past/.test(e.message)));
    assert.match(prompt, /local time is .*\(Asia\/Kolkata\)/);
  } finally {
    globalThis.fetch = real;
    delete process.env.GROQ_API_KEY;
  }
});
