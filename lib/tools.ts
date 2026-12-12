// The only actions the agent can take. Each tool declares its risk; the engine (not the model) decides
// what runs automatically and what waits for the user's approval.
import { z } from "zod";
import { APP_QUERY, extractApplications, looksLikeApplication, upsertApplications } from "./features";
import { eventIdFor, type Google } from "./google";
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
const oneLine = (s: string) => !/[\r\n]/.test(s);
const mail = z.object({
  to: z.string().min(3).refine(oneLine, "no line breaks").refine((s) => s.includes("@"), "must be an email address"),
  subject: z.string().refine(oneLine, "no line breaks"),
  body: z.string(),
  threadId: z.string().optional(),
});
const iso = z.string().refine((s) => !isNaN(Date.parse(s)), "must be an ISO date-time");
const fmt = (s: string) => new Date(s).toLocaleString("en-IN", { weekday: "short", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });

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
    async run({ doc, google }, a) {
      if (google) return { data: a, confirmation: await google.draft(a) };
      const id = `d_${uid()}`;
      doc.mock.drafts.push({ id, to: a.to, subject: a.subject, body: a.body });
      return { data: a, confirmation: id };
    },
  }),
  "gmail.send": tool({
    risk: "send",
    label: "Send email",
    args: mail.extend({ followUpDays: z.number().int().min(1).max(14).optional().describe("Set when you expect a reply: yolo checks for one and reminds the user after this many days") }),
    async run({ doc, google }, a) {
      if (google) return { data: a, confirmation: await google.send(a) };
      const id = `m_${uid()}`;
      doc.mock.sent.push({ id, to: a.to, subject: a.subject, body: a.body, at: new Date().toISOString() });
      return { data: a, confirmation: id };
    },
    verify: async ({ doc, google }, _a, id) => (google ? google.isSent(id) : doc.mock.sent.some((m) => m.id === id)),
    preview: (a) => ({ title: "Send email", target: a.to, preview: `${a.subject}\n\n${a.body}`, consequence: "This email will be sent from your account and can't be unsent." }),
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
