// Workflow registry. Each signature workflow from the blueprint is one entry: a hint for the AI planner
// and an offline planner used when no Claude key is set. Adding a workflow = adding an entry here.
import type { CalEvent, Email } from "./types";
import type { ToolName } from "./tools";

export type PlanStep = { tool: ToolName; description: string; args: Record<string, unknown> };
export type Plan = { title: string; summary: string; kind: string; question?: string; steps: PlanStep[] };
export type PlanContext = { request: string; emails: Email[]; events: CalEvent[]; prefs: string[]; now: string };

type Template = { kind: string; name: string; match: RegExp; hint: string; offline: (c: PlanContext) => Plan };

const nameOf = (from: string) => from.replace(/<.*>/, "").trim().split(" ").slice(-1)[0] || "there";
const addrOf = (from: string) => from.match(/<(.+)>/)?.[1] ?? from;
const plusMin = (iso: string, m: number) => new Date(Date.parse(iso) + m * 6e4).toISOString();

/** Offline time parsing for "tomorrow 9am", "at 5:30 pm", "tonight": enough for the templates; the AI planner handles the rest. */
export function whenOf(text: string, now = new Date()): string | undefined {
  const t = text.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  const day = /day after tomorrow/i.test(text) ? 2 : /tomorrow/i.test(text) ? 1 : 0;
  if (!t && !day && !/tonight/i.test(text)) return;
  const d = new Date(now);
  d.setDate(d.getDate() + day);
  const h = t ? (Number(t[1]) % 12) + (t[3].toLowerCase() === "pm" ? 12 : 0) : /tonight/i.test(text) ? 20 : 9;
  d.setHours(h, t?.[2] ? Number(t[2]) : 0, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

export const WORKFLOWS: Template[] = [
  {
    kind: "make",
    name: "Make & send",
    match: /(resume|\bcv\b|\bppt\b|presentation|slides|\bdeck\b|whatsapp)/i,
    hint: "Make files with docs.resume / docs.slides (put ALL the user's details in the args). To send a made file, add gmail.send with attachments [\"@files\"]. If the user gives a time, set sendAt and add a calendar.create reminder at that time. For WhatsApp use whatsapp.prepare (user taps Send in WhatsApp).",
    offline(c) {
      const r = c.request;
      const steps: PlanStep[] = [];
      const to = r.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0];
      const sendAt = whenOf(r, new Date(c.now));
      if (/resume|\bcv\b/i.test(r)) steps.push({ tool: "docs.resume", description: "Write your resume", args: { details: r } });
      if (/\bppt\b|presentation|slides|\bdeck\b/i.test(r)) steps.push({ tool: "docs.slides", description: "Make the slides", args: { topic: r, slides: Number(r.match(/(\d{1,2})\s*slides?/i)?.[1] ?? 6) } });
      if (/whatsapp/i.test(r)) {
        const phone = r.match(/\+?\d[\d\s-]{8,14}\d/)?.[0];
        const text = r.split(/\b(?:saying|that|:)\s*/i).slice(1).join(" ").trim() || r;
        steps.push({ tool: "whatsapp.prepare", description: "Write the WhatsApp message", args: { ...(phone ? { phone } : {}), text: text.charAt(0).toUpperCase() + text.slice(1) } });
      }
      if (to && steps.some((s) => s.tool.startsWith("docs."))) {
        const what = steps.some((s) => s.tool === "docs.resume") ? "my resume" : "the presentation";
        steps.push({ tool: "gmail.send", description: `Email ${what} to ${to}${sendAt ? " (scheduled)" : ""}`, args: { to, subject: what === "my resume" ? "Resume" : "Presentation", body: `Hi,\n\nPlease find ${what} attached.\n\nBest regards`, attachments: ["@files"], ...(sendAt ? { sendAt } : {}) } });
      }
      if (sendAt && to) steps.push({ tool: "calendar.create", description: "Reminder on your calendar when it goes out", args: { title: `yolo sends: email to ${to}`, start: sendAt, end: plusMin(sendAt, 15) } });
      return { title: "Make it for you", summary: steps.length ? "Here's what I'll make. Sending waits for your OK." : "Tell me what to make: a resume, slides, or a WhatsApp message.", kind: "make", steps };
    },
  },
  {
    kind: "applications",
    name: "Application tracker",
    match: /(application|applied|internship|job|tracker|placement)/i,
    hint: "Run applications.scan to update the tracker from email. Add a task for each assessment or interview step the user must do.",
    offline: () => ({
      title: "Update my application tracker",
      summary: "I'll look through your email for internship and job applications and update the tracker.",
      kind: "applications",
      steps: [{ tool: "applications.scan", description: "Find applications in your email and update the tracker", args: {} }],
    }),
  },
  {
    kind: "money",
    name: "Money & deadlines",
    match: /(return|refund|subscription|autopay|auto-debit|renew|bill|due|deadline|payment|order)/i,
    hint: "Run money.scan to find return windows, subscriptions/autopay renewals, bills and deadlines in email; it adds reminders. yolo can't cancel or return things itself: to cancel, draft an email (gmail.draft + gmail.send) or point the user to the merchant's page.",
    offline: () => ({
      title: "Check my returns, renewals and bills",
      summary: "I'll look for return windows, subscriptions, autopays, bills and deadlines in your email and remind you before each one.",
      kind: "money",
      steps: [{ tool: "money.scan", description: "Find returns, renewals, bills and deadlines in your email", args: {} }],
    }),
  },
  {
    kind: "meeting_followup",
    name: "Meeting follow-up",
    match: /(meeting|recap|after (the|my) call|follow.?up)/i,
    hint: "Find the most recent finished meeting with attendees (calendar includes yesterday). Draft a short recap + next steps to the attendees (gmail.draft, then gmail.send), and add tasks for the user's own action items.",
    offline(c) {
      const now = Date.parse(c.now);
      const m = c.events.filter((e) => e.attendees?.length && Date.parse(e.end) <= now && now - Date.parse(e.end) < 2 * 864e5).sort((a, b) => b.end.localeCompare(a.end))[0];
      if (!m) return { title: "Meeting follow-up", summary: "I didn't find a meeting with other people in the last two days.", kind: "meeting_followup", steps: [] };
      const args = { to: m.attendees!.join(", "), subject: `Recap: ${m.title}`, body: `Hi all,\n\nThanks for the time today. Quick recap of "${m.title}":\n\n- What we discussed:\n- Next steps:\n\nLet me know if I missed anything.\n\nBest,\nAnsy` };
      return {
        title: `Follow up on "${m.title}"`,
        summary: `I'll send a recap to ${m.attendees!.length} attendee${m.attendees!.length > 1 ? "s" : ""} and add a task for your action items.`,
        kind: "meeting_followup",
        steps: [
          { tool: "gmail.draft", description: `Draft a recap of "${m.title}"`, args },
          { tool: "gmail.send", description: `Send the recap to ${m.attendees!.join(", ")}`, args },
          { tool: "tasks.create", description: "Track your action items", args: { title: `Action items from ${m.title}`, due: plusMin(m.end, 24 * 60) } },
        ],
      };
    },
  },
  {
    kind: "inbox_calendar",
    name: "Email + calendar",
    match: /(email|inbox|mail|repl|tomorrow|prepare|prep|calendar|clash|schedule)/i,
    hint: "Reply to important emails (draft first, then a send step), fix calendar clashes by moving the later event, and add tasks for promised work.",
    offline(c) {
      const steps: PlanStep[] = [];
      for (const m of c.emails.filter((e) => e.important).slice(0, 2)) {
        const asks = /availability|chat/i.test(m.snippet);
        const body = `Hi ${nameOf(m.from)},\n\nThank you for your email. ${asks ? "I'm free tomorrow between 11 AM and 1 PM, or Thursday after 3 PM. Whichever suits you." : "That works for me, I'll take care of it and confirm once done."}\n\nBest,\nAnsy`;
        const mailArgs = { to: addrOf(m.from), subject: m.subject.startsWith("Re:") ? m.subject : `Re: ${m.subject}`, body, threadId: m.threadId };
        steps.push({ tool: "gmail.draft", description: `Draft a reply to ${nameOf(m.from)}`, args: mailArgs });
        steps.push({ tool: "gmail.send", description: `Send the reply to ${nameOf(m.from)}`, args: asks ? { ...mailArgs, followUpDays: 3 } : mailArgs });
        if (/by (friday|monday|tomorrow)/i.test(m.snippet)) steps.push({ tool: "tasks.create", description: "Track the promised work", args: { title: `Follow through: ${m.subject.replace(/^Re:\s*/, "")}` } });
      }
      const ev = [...c.events].sort((a, b) => a.start.localeCompare(b.start));
      for (let i = 1; i < ev.length; i++) {
        if (ev[i].start < ev[i - 1].end) {
          const dur = (Date.parse(ev[i].end) - Date.parse(ev[i].start)) / 6e4;
          const start = ev[i - 1].end;
          steps.push({ tool: "calendar.move", description: `Move "${ev[i].title}" so it no longer clashes with "${ev[i - 1].title}"`, args: { eventId: ev[i].id, title: ev[i].title, start, end: plusMin(start, dur) } });
          break;
        }
      }
      return { title: "Inbox and calendar tidy-up", summary: `I read ${c.emails.length} emails and ${c.events.length} events. ${steps.length ? "Here's what I'll do." : "Nothing needs action right now."}`, kind: "inbox_calendar", steps };
    },
  },
  {
    kind: "weekly_plan",
    name: "Weekly plan",
    match: /(week|plan|focus|deadline|overdue)/i,
    hint: "Review events and open tasks, find deadlines and clashes, and propose a realistic week with a few focus blocks (calendar.create, approval needed) and tasks.",
    offline(c) {
      const day = (o: number, h: number) => {
        const d = new Date();
        d.setDate(d.getDate() + o);
        d.setHours(h, 0, 0, 0);
        return d.toISOString();
      };
      return {
        title: "Plan my week",
        summary: `You have ${c.events.length} events coming up. I'll protect two focus blocks and list what's due.`,
        kind: "weekly_plan",
        steps: [
          { tool: "calendar.create", description: "Focus block for deep work", args: { title: "Focus: assignments", start: day(1, 11), end: day(1, 13) } },
          { tool: "calendar.create", description: "Focus block for applications", args: { title: "Focus: applications", start: day(3, 16), end: day(3, 18) } },
          { tool: "tasks.create", description: "Weekly review", args: { title: "Sunday: review the week with yolo", due: day(6, 18) } },
        ],
      };
    },
  },
];

export function offlinePlan(c: PlanContext): Plan {
  const t = WORKFLOWS.find((w) => w.match.test(c.request));
  if (t) return t.offline(c);
  return {
    title: c.request.slice(0, 60),
    summary: "I saved this as a task. Connect Claude (ANTHROPIC_API_KEY) for full planning of any request.",
    kind: "other",
    steps: [{ tool: "tasks.create", description: "Save as a task", args: { title: c.request.slice(0, 120) } }],
  };
}
