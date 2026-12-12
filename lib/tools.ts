// The only actions the agent can take. Each tool declares its risk; the engine (not the model) decides
// what runs automatically and what waits for the user's approval.
import { z } from "zod";
import type { Risk, UserDoc } from "./types";

// shortcut: practice inbox and calendar only; real Gmail/Calendar arrive in phase 2
export type Ctx = { doc: UserDoc };
type Result = { data: unknown; confirmation?: string };
type Preview = { title: string; target: string; preview: string; consequence: string };

type Tool<S extends z.ZodTypeAny = z.ZodTypeAny> = {
  risk: Risk;
  label: string;
  args: S;
  run: (ctx: Ctx, a: z.infer<S>) => Promise<Result>;
  preview?: (a: z.infer<S>) => Preview;
};
const tool = <S extends z.ZodTypeAny>(t: Tool<S>) => t;

const uid = () => crypto.randomUUID().slice(0, 8);
const mail = z.object({ to: z.string().min(3), subject: z.string(), body: z.string(), threadId: z.string().optional() });
const iso = z.string().refine((s) => !isNaN(Date.parse(s)), "must be an ISO date-time");
const fmt = (s: string) => new Date(s).toLocaleString("en-IN", { weekday: "short", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });

export const TOOLS = {
  "gmail.search": tool({
    risk: "read",
    label: "Read inbox",
    args: z.object({ query: z.string().default("is:important newer_than:2d"), max: z.number().int().min(1).max(20).default(8) }),
    async run({ doc }, a) {
      return { data: doc.mock.inbox.filter((m) => !a.query.includes("important") || m.important).slice(0, a.max) };
    },
  }),
  "calendar.list": tool({
    risk: "read",
    label: "Read calendar",
    args: z.object({ days: z.number().int().min(1).max(14).default(2) }),
    async run({ doc }, a) {
      const from = new Date();
      from.setHours(0, 0, 0, 0);
      const to = new Date(from.getTime() + a.days * 864e5);
      return { data: doc.mock.events.filter((e) => new Date(e.start) >= from && new Date(e.start) < to).sort((x, y) => x.start.localeCompare(y.start)) };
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
    async run({ doc }, a) {
      const id = `d_${uid()}`;
      doc.mock.drafts.push({ id, to: a.to, subject: a.subject, body: a.body });
      return { data: a, confirmation: id };
    },
  }),
  "gmail.send": tool({
    risk: "send",
    label: "Send email",
    args: mail,
    async run({ doc }, a) {
      const id = `m_${uid()}`;
      doc.mock.sent.push({ id, to: a.to, subject: a.subject, body: a.body, at: new Date().toISOString() });
      return { data: a, confirmation: id };
    },
    preview: (a) => ({ title: "Send email", target: a.to, preview: `${a.subject}\n\n${a.body}`, consequence: "This email will be sent from your account and can't be unsent." }),
  }),
  "calendar.create": tool({
    risk: "write",
    label: "Add event",
    args: z.object({ title: z.string().min(1), start: iso, end: iso, attendees: z.array(z.string()).optional() }),
    async run({ doc }, a) {
      const id = `e_${uid()}`;
      doc.mock.events.push({ id, ...a });
      return { data: a, confirmation: id };
    },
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
    async run({ doc }, a) {
      const e = doc.mock.events.find((x) => x.id === a.eventId);
      if (!e) throw new Error("event not found");
      Object.assign(e, { start: a.start, end: a.end });
      return { data: a, confirmation: e.id };
    },
    preview: (a) => ({ title: "Move event", target: a.title ?? "Calendar event", preview: `New time: ${fmt(a.start)} → ${fmt(a.end)}`, consequence: "Attendees see the new time." }),
  }),
} satisfies Record<string, Tool>;

export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];
export const isTool = (n: string): n is ToolName => n in TOOLS;

/** Policy from the blueprint: reads and drafts run automatically; writes and sends need explicit approval. */
export const needsApproval = (n: ToolName) => TOOLS[n].risk === "write" || TOOLS[n].risk === "send";

export function describeTools() {
  return TOOL_NAMES.map((n) => `- ${n} (${TOOLS[n].risk}): ${TOOLS[n].label}. Args JSON schema: ${JSON.stringify(z.toJSONSchema(TOOLS[n].args, { io: "input" }))}`).join("\n");
}
