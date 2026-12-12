// The only actions the agent can take. Each tool declares its risk; the engine (not the model) decides
// what runs automatically and what waits for the user's approval.
import { z } from "zod";
import { APP_QUERY, extractApplications, looksLikeApplication, upsertApplications } from "./features";
import { eventIdFor, type Google } from "./google";
import { makeResume, makeSlides } from "./docs";
import { extractMoney, looksLikeMoney, MONEY_QUERY, upsertMoney } from "./money";
import { getFile, putFile } from "./store";
import type { Risk, UserDoc } from "./types";

// With Google connected, tools act on real Gmail/Calendar; otherwise on the practice inbox and calendar in doc.mock.
// stepId is set when a workflow step runs, so writes can use it as an idempotency key.
export type Ctx = { doc: UserDoc; google?: Google; stepId?: string };
type Result = { data: unknown; confirmation?: string };
type Preview = { title: string; target: string; preview: string; consequence: string };

type Tool<S extends z.ZodTypeAny = z.ZodTypeAny> = {
  risk: Risk;
  label: string;
  args: S;
  run: (ctx: Ctx, a: z.infer<S>) => Promise<Result>;
  preview?: (a: z.infer<S>) => Preview;
  /** Asks the provider whether the action really happened. Runs after every write/send. */
  verify?: (ctx: Ctx, a: z.infer<S>, confirmation: string) => Promise<boolean>;
};
const tool = <S extends z.ZodTypeAny>(t: Tool<S>) => t;

const uid = () => crypto.randomUUID().slice(0, 8);
const iso = z.string().refine((s) => !isNaN(Date.parse(s)), "must be an ISO date-time");
const fmt = (s: string) => new Date(s).toLocaleString("en-IN", { weekday: "short", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });
const oneLine = (s: string) => !/[\r\n]/.test(s);
const mail = z.object({
  to: z.string().min(3).refine(oneLine, "no line breaks").refine((s) => s.includes("@"), "must be an email address"),
  subject: z.string().refine(oneLine, "no line breaks"),
  body: z.string(),
  threadId: z.string().optional(),
  attachments: z.array(z.string()).max(5).optional().describe('File ids to attach. Use ["@files"] to attach the files made by earlier steps of this plan'),
  sendAt: iso.optional().describe("Send later at this time (ISO with offset). Omit to send right after approval"),
});

/** Loads attachment bytes; only the user's own files resolve. */
async function filesFor(ctx: Ctx, ids?: string[]) {
  const files = await Promise.all((ids ?? []).map((id) => getFile(ctx.doc.user.id, id)));
  if (files.some((f) => !f)) throw new Error("An attachment is missing. Make the file again.");
  return files as NonNullable<(typeof files)[number]>[];
}
const fmtMail = (a: { subject: string; body: string; attachments?: string[]; sendAt?: string }) =>
  `${a.subject}\n\n${a.body}${a.attachments?.length ? `\n\n📎 ${a.attachments.length} attachment${a.attachments.length > 1 ? "s" : ""}` : ""}${a.sendAt ? `\n⏰ Sends ${fmt(a.sendAt)}` : ""}`;

export const TOOLS = {
  "gmail.search": tool({
    risk: "read",
    label: "Read inbox",
    args: z.object({ query: z.string().default("is:important newer_than:2d"), max: z.number().int().min(1).max(20).default(8) }),
    async run({ doc, google }, a) {
      if (google) return { data: await google.searchMail(a.query, a.max) };
      return { data: doc.mock.inbox.filter((m) => !a.query.includes("important") || m.important).slice(0, a.max) };
    },
  }),
  "calendar.list": tool({
    risk: "read",
    label: "Read calendar",
    args: z.object({ days: z.number().int().min(1).max(14).default(2), pastDays: z.number().int().min(0).max(7).default(0).describe("Also include this many past days") }),
    async run({ doc, google }, a) {
      const from = new Date();
      from.setHours(0, 0, 0, 0);
      from.setDate(from.getDate() - a.pastDays);
      const to = new Date(from.getTime() + (a.days + a.pastDays) * 864e5);
      if (google) return { data: await google.listEvents(from, to) };
      return { data: doc.mock.events.filter((e) => new Date(e.start) >= from && new Date(e.start) < to).sort((x, y) => x.start.localeCompare(y.start)) };
    },
  }),
  "applications.scan": tool({
    risk: "draft",
    label: "Update application tracker",
    args: z.object({}),
    async run({ doc, google }) {
      const mail = google ? await google.searchMail(APP_QUERY, 20) : doc.mock.inbox.filter(looksLikeApplication);
      const r = upsertApplications(doc, await extractApplications(mail));
      return { data: r, confirmation: `apps:${r.total}` };
    },
  }),
  "docs.resume": tool({
    risk: "draft",
    label: "Make a resume",
    args: z.object({ details: z.string().min(10).describe("Everything the user said about their education, experience, projects, skills and contact details") }),
    async run({ doc }, a) {
      const f = await makeResume(a.details, doc.user.name);
      const fileId = await putFile(doc.user.id, f);
      return { data: { fileId, name: f.name, title: f.title }, confirmation: fileId };
    },
  }),
  "docs.slides": tool({
    risk: "draft",
    label: "Make slides",
    args: z.object({ topic: z.string().min(3).describe("Topic plus any points the user wants covered"), slides: z.number().int().min(3).max(15).default(6) }),
    async run({ doc }, a) {
      const f = await makeSlides(a.topic, a.slides);
      const fileId = await putFile(doc.user.id, f);
      return { data: { fileId, name: f.name, title: f.title }, confirmation: fileId };
    },
  }),
  "whatsapp.prepare": tool({
    risk: "draft",
    label: "Prepare WhatsApp message",
    // WhatsApp has no API for personal accounts: this makes a link that opens the chat with the text typed in; the user taps Send.
    args: z.object({ phone: z.string().regex(/^\+?\d[\d\s-]{7,16}$/, "phone number with country code").optional(), text: z.string().min(1).max(3000) }),
    async run(_ctx, a) {
      const digits = a.phone?.replace(/\D/g, "");
      const link = `https://wa.me/${digits && digits.length === 10 ? `91${digits}` : (digits ?? "")}?text=${encodeURIComponent(a.text)}`;
      return { data: { link, text: a.text, phone: digits }, confirmation: link };
    },
  }),
  "money.scan": tool({
    risk: "draft",
    label: "Update money & deadlines",
    args: z.object({}),
    async run({ doc, google }) {
      const mail = google ? await google.searchMail(MONEY_QUERY, 20) : doc.mock.inbox.filter(looksLikeMoney);
      const r = upsertMoney(doc, await extractMoney(mail));
      return { data: r, confirmation: `money:${r.total}` };
    },
  }),
  "tasks.create": tool({
    risk: "draft",
    label: "Add task",
    args: z.object({ title: z.string().min(1), due: iso.optional() }),
    async run({ doc }, a) {
      const id = uid();
      doc.tasks.push({ id, title: a.title, due: a.due, done: false, source: "workflow" });
      return { data: { id }, confirmation: id };
    },
  }),
  "gmail.draft": tool({
    risk: "draft",
    label: "Draft email",
    args: mail,
    async run(ctx, a) {
      const { doc, google } = ctx;
      if (google) return { data: a, confirmation: await google.draft({ ...a, files: await filesFor(ctx, a.attachments) }) };
      const id = `d_${uid()}`;
      doc.mock.drafts.push({ id, to: a.to, subject: a.subject, body: a.body });
      return { data: a, confirmation: id };
    },
  }),
  "gmail.send": tool({
    risk: "send",
    label: "Send email",
    args: mail.extend({ followUpDays: z.number().int().min(1).max(14).optional().describe("Set when you expect a reply: yolo checks for one and reminds the user after this many days") }),
    async run(ctx, a) {
      const { doc, google } = ctx;
      const files = await filesFor(ctx, a.attachments);
      if (google) return { data: a, confirmation: await google.send({ ...a, files }) };
      const id = `m_${uid()}`;
      doc.mock.sent.push({ id, to: a.to, subject: a.subject, body: a.body, at: new Date().toISOString(), files: files.map((f) => f.name) });
      return { data: a, confirmation: id };
    },
    verify: async ({ doc, google }, _a, id) => (google ? google.isSent(id) : doc.mock.sent.some((m) => m.id === id)),
    preview: (a) => ({ title: a.sendAt ? "Schedule email" : "Send email", target: a.to, preview: fmtMail(a), consequence: a.sendAt ? `This email will be sent from your account at ${fmt(a.sendAt)}. You can cancel it until then.` : "This email will be sent from your account and can't be unsent." }),
  }),
  "calendar.create": tool({
    risk: "write",
    label: "Add event",
    args: z.object({ title: z.string().min(1), start: iso, end: iso, attendees: z.array(z.string()).optional() }),
    async run({ doc, google, stepId }, a) {
      if (google) return { data: a, confirmation: await google.createEvent(eventIdFor(stepId ?? uid()), a) };
      const id = `e_${uid()}`;
      doc.mock.events.push({ id, ...a });
      return { data: a, confirmation: id };
    },
    verify: async (ctx, a, id) => sameTimes(await findEvent(ctx, id), a),
    preview: (a) => ({
      title: "Add event",
      target: a.title,
      preview: `${fmt(a.start)} → ${fmt(a.end)}${a.attendees?.length ? `\nInvites: ${a.attendees.join(", ")}` : ""}`,
      consequence: a.attendees?.length ? "Invites go out to the people listed." : "Adds this to your calendar.",
    }),
  }),
  "calendar.move": tool({
    risk: "write",
    label: "Move event",
    args: z.object({ eventId: z.string(), title: z.string().optional(), start: iso, end: iso }),
    async run({ doc, google }, a) {
      if (google) return { data: a, confirmation: await google.moveEvent(a.eventId, a.start, a.end) };
      const e = doc.mock.events.find((x) => x.id === a.eventId);
      if (!e) throw new Error("event not found");
      Object.assign(e, { start: a.start, end: a.end });
      return { data: a, confirmation: e.id };
    },
    verify: async (ctx, a, id) => sameTimes(await findEvent(ctx, id), a),
    preview: (a) => ({ title: "Move event", target: a.title ?? "Calendar event", preview: `New time: ${fmt(a.start)} → ${fmt(a.end)}`, consequence: "Attendees see the new time." }),
  }),
} satisfies Record<string, Tool>;

async function findEvent({ doc, google }: Ctx, id: string) {
  return google ? google.getEvent(id) : (doc.mock.events.find((e) => e.id === id) ?? null);
}
const sameTimes = (e: { start: string; end: string } | null, a: { start: string; end: string }) =>
  !!e && Date.parse(e.start) === Date.parse(a.start) && Date.parse(e.end) === Date.parse(a.end);

export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];
export const isTool = (n: string): n is ToolName => n in TOOLS;

/** Policy from the blueprint: reads and drafts run automatically; writes and sends need explicit approval. */
export const needsApproval = (n: ToolName) => TOOLS[n].risk === "write" || TOOLS[n].risk === "send";

export function describeTools() {
  return TOOL_NAMES.map((n) => `- ${n} (${TOOLS[n].risk}): ${TOOLS[n].label}. Args JSON schema: ${JSON.stringify(z.toJSONSchema(TOOLS[n].args, { io: "input" }))}`).join("\n");
}
