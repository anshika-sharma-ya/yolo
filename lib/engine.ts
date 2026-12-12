// Workflow state machine: understand → plan → prepare → approve → execute → verify → follow up.
import { googleConfigured, googleFor, isTransient, type ApiError } from "./google";
import { makePlan } from "./planner";
import { award } from "./rewards";
import { isTool, needsApproval, TOOLS, type Ctx, type ToolName } from "./tools";
import type { ActivityEvent, Approval, CalEvent, Email, Step, UserDoc, Workflow } from "./types";

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const addrOf = (s: string) => s.match(/<([^>]+)>/)?.[1] ?? s.trim();

// Test hook: retry/verify delays are zeroed in tests.
export const timing = { backoffMs: [500, 2000], verifyMs: 1500 };

export const ctxFor = (doc: UserDoc): Ctx => ({ doc, google: doc.google && googleConfigured() ? googleFor(doc) : undefined });

export function log(doc: UserDoc, e: Omit<ActivityEvent, "id" | "at">) {
  doc.activity.unshift({ id: id(), at: now(), ...e });
  doc.activity.length = Math.min(doc.activity.length, 500);
}

/** Retries only failures that can't have taken effect, so a send is never duplicated: a 429 is safe to retry,
 *  but a 5xx or a dropped connection on a send might have gone through, so that one stops for the user. */
const retryable = (name: ToolName, e: unknown) => isTransient(e) && (TOOLS[name].risk !== "send" || (e as ApiError).status === 429);

async function runTool(ctx: Ctx, wfId: string | undefined, step: Pick<Step, "tool" | "args" | "description"> & { id?: string }) {
  const name = step.tool as ToolName;
  const t = TOOLS[name];
  for (let attempt = 0; ; attempt++) {
    try {
      // @ts-expect-error args are validated against this tool's own schema
      const r = await t.run({ ...ctx, stepId: step.id }, t.args.parse(step.args));
      log(ctx.doc, { workflowId: wfId, kind: "tool", tool: name, ok: true, message: `${t.label}: ${step.description}` });
      return r;
    } catch (e) {
      const again = attempt < timing.backoffMs.length && retryable(name, e);
      log(ctx.doc, { workflowId: wfId, kind: "error", tool: name, ok: false, message: `${t.label} failed: ${(e as Error).message}${again ? " · retrying" : ""}` });
      if (!again) throw e;
      await sleep(timing.backoffMs[attempt]);
    }
  }
}

/** Asks the provider whether a write really happened; a few tries because Gmail and Calendar can lag a moment. */
async function verify(ctx: Ctx, wfId: string, step: Step) {
  const t = TOOLS[step.tool as ToolName];
  if (!("verify" in t) || !step.confirmation) return true;
  for (let i = 0; i < 3; i++) {
    try {
      // @ts-expect-error args are validated against this tool's own schema
      if (await t.verify(ctx, t.args.parse(step.args), step.confirmation)) {
        log(ctx.doc, { workflowId: wfId, kind: "verify", tool: step.tool, ok: true, message: `Confirmed: ${step.description}` });
        return true;
      }
    } catch {
      // treat a failed check like "not visible yet"
    }
    if (i < 2) await sleep(timing.verifyMs);
  }
  log(ctx.doc, { workflowId: wfId, kind: "verify", tool: step.tool, ok: false, message: `Couldn't confirm: ${step.description}` });
  return false;
}

export async function gatherContext(ctx: Ctx) {
  const [mail, cal] = await Promise.all([
    runTool(ctx, undefined, { tool: "gmail.search", args: {}, description: "Look at important recent email" }).catch(() => ({ data: [] })),
    runTool(ctx, undefined, { tool: "calendar.list", args: { days: 7, pastDays: 1 }, description: "Look at yesterday and the next 7 days" }).catch(() => ({ data: [] })),
  ]);
  return { emails: mail.data as Email[], events: cal.data as CalEvent[] };
}

export async function startWorkflow(ctx: Ctx, request: string): Promise<Workflow> {
  const { doc } = ctx;
  const wf: Workflow = { id: id(), request, title: "Planning…", summary: "", kind: "other", status: "running", steps: [], createdAt: now(), updatedAt: now() };
  doc.workflows.unshift(wf);
  log(doc, { workflowId: wf.id, kind: "plan", message: `New request: "${request}"` });

  const context = await gatherContext(ctx);
  try {
    const { plan, dropped, source } = await makePlan({ request, ...context, prefs: doc.user.prefs, now: now() });
    Object.assign(wf, { title: plan.title, summary: plan.summary, kind: plan.kind, question: plan.question });
    wf.steps = plan.steps.map((s) => ({ id: id(), tool: s.tool, description: s.description, args: s.args, status: "pending", attempts: 0 }));
    log(doc, { workflowId: wf.id, kind: "plan", message: `Planned ${wf.steps.length} steps (${source} planner)` });
    for (const d of dropped) log(doc, { workflowId: wf.id, kind: "error", ok: false, message: d.startsWith("AI unavailable") ? d : `Rejected an invalid step: ${d}` });
  } catch (e) {
    wf.status = "failed";
    log(doc, { workflowId: wf.id, kind: "error", ok: false, message: `Planning failed: ${(e as Error).message}` });
    return wf;
  }
  if (wf.question) {
    wf.status = "blocked";
    return wf;
  }
  await advance(ctx, wf);
  return wf;
}

/** Runs every step it can; stops at the first step that needs approval. */
export async function advance(ctx: Ctx, wf: Workflow) {
  if (["paused", "cancelled", "completed", "failed"].includes(wf.status)) return;
  wf.status = "running";
  for (const step of wf.steps) {
    if (step.status === "done" || step.status === "skipped") continue;
    if (step.status === "waiting_approval") return setStatus(wf, "blocked");
    resolveFiles(wf, step);
    if (step.status === "scheduled" || (step.approved && isLater(step))) {
      if (step.status !== "scheduled") log(ctx.doc, { workflowId: wf.id, kind: "system", tool: step.tool, message: `Scheduled for ${new Date(String(step.args.sendAt)).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}: ${step.description}` });
      step.status = "scheduled";
      return setStatus(wf, "scheduled");
    }
    if (!isTool(step.tool)) {
      Object.assign(step, { status: "failed", error: "Unknown tool" });
      return finish(ctx, wf, "failed");
    }
    if (needsApproval(step.tool) && !step.approved) {
      requestApproval(ctx.doc, wf, step);
      return setStatus(wf, "blocked");
    }
    // a step that already ran (e.g. sent, then verification failed) is only re-verified, never re-run
    const key = `${wf.id}:${step.id}`;
    const prior = ctx.doc.idempotency[key];
    if (!prior) {
      step.attempts++;
      try {
        const r = await runTool(ctx, wf.id, step);
        ctx.doc.idempotency[key] = { data: r.data, confirmation: r.confirmation };
      } catch (e) {
        const sendMaybe = TOOLS[step.tool].risk === "send" && isTransient(e);
        Object.assign(step, { status: "failed", error: sendMaybe ? `${(e as Error).message}. It may have been sent: check your Sent folder before retrying.` : (e as Error).message });
        return finish(ctx, wf, "failed");
      }
    }
    const done = ctx.doc.idempotency[key];
    Object.assign(step, { result: done.data, confirmation: done.confirmation });
    if (!(await verify(ctx, wf.id, step))) {
      Object.assign(step, { status: "failed", error: "Couldn't confirm this happened. Retry checks again." });
      return finish(ctx, wf, "failed");
    }
    Object.assign(step, { status: "done", error: undefined });
    if (step.tool === "gmail.send") {
      addFollowUp(ctx.doc, wf, step);
      reward(ctx.doc, "email");
    }
  }
  finish(ctx, wf, "completed");
}

function addFollowUp(doc: UserDoc, wf: Workflow, step: Step) {
  const a = step.args as { to: string; subject: string; followUpDays?: number };
  if (!a.followUpDays) return;
  const to = addrOf(a.to);
  doc.tasks.push({
    id: id(),
    title: `Reply from ${to}: ${a.subject.replace(/^Re:\s*/i, "")}`,
    due: new Date(Date.now() + a.followUpDays * 864e5).toISOString(),
    done: false,
    source: "followup",
    workflowId: wf.id,
    check: { to, after: now() },
  });
  log(doc, { workflowId: wf.id, kind: "followup", message: `I'll watch for a reply from ${to} for ${a.followUpDays} day${a.followUpDays > 1 ? "s" : ""}` });
}

/** Checks open follow-ups for replies. Throttled, because the app polls state every 20 s. */
export async function sweepFollowUps(ctx: Ctx, minGapMs = 5 * 60_000) {
  const { doc } = ctx;
  if (doc.sweptAt && Date.now() - Date.parse(doc.sweptAt) < minGapMs) return;
  doc.sweptAt = now();
  for (const t of doc.tasks.filter((x) => x.check && !x.done)) {
    const { to, after } = t.check!;
    let replied = false;
    try {
      replied = ctx.google
        ? (await ctx.google.searchMail(`from:${to} after:${Math.floor(Date.parse(after) / 1000)}`, 1)).length > 0
        : doc.mock.inbox.some((m) => addrOf(m.from).toLowerCase() === to.toLowerCase() && m.date > after && m.date <= now());
    } catch {
      continue; // try again next sweep
    }
    if (replied) {
      t.done = true;
      log(doc, { workflowId: t.workflowId, kind: "followup", ok: true, message: `${to} replied. Follow-up closed.` });
    } else if (t.due && Date.parse(t.due) < Date.now() && !t.notified) {
      t.notified = true;
      log(doc, { workflowId: t.workflowId, kind: "followup", ok: false, message: `No reply from ${to} yet. Ask yolo to send a nudge?` });
    }
  }
}

/** Send an email the user wrote or approved on the Compose screen: their tap on Send is the approval.
 *  Runs as a one-step workflow so it gets the same verification, activity log and follow-up as any other send. */
export async function sendNow(ctx: Ctx, mail: { to: string; subject: string; body: string; threadId?: string; followUpDays?: number; sendAt?: string }) {
  const args = TOOLS["gmail.send"].args.parse(mail) as Record<string, unknown>;
  const wf: Workflow = {
    id: id(), request: `Send an email to ${mail.to}`, title: `Email to ${mail.to}`, summary: mail.subject, kind: "compose", status: "running",
    steps: [{ id: id(), tool: "gmail.send", description: `Send "${mail.subject}" to ${mail.to}`, args, status: "pending", approved: true, attempts: 0 }],
    createdAt: now(), updatedAt: now(),
  };
  ctx.doc.workflows.unshift(wf);
  log(ctx.doc, { workflowId: wf.id, kind: "approval", tool: "gmail.send", ok: true, message: `You sent from Compose: ${mail.subject} → ${mail.to}` });
  await advance(ctx, wf);
  return wf;
}

/** Retry a failed workflow from its failed step, or cancel one that hasn't finished. */
export async function control(ctx: Ctx, wfId: string, action: "retry" | "cancel") {
  const wf = ctx.doc.workflows.find((w) => w.id === wfId);
  if (!wf) throw new Error("Workflow not found");
  if (action === "cancel") {
    if (["completed", "cancelled"].includes(wf.status)) throw new Error("This one is already finished");
    for (const a of ctx.doc.approvals.filter((x) => x.workflowId === wf.id && x.status === "pending")) Object.assign(a, { status: "rejected", decidedAt: now() });
    for (const s of wf.steps.filter((x) => ["pending", "waiting_approval", "scheduled"].includes(x.status))) s.status = "skipped";
    setStatus(wf, "cancelled");
    log(ctx.doc, { workflowId: wf.id, kind: "system", message: `Cancelled: ${wf.title}` });
    return wf;
  }
  if (wf.status !== "failed") throw new Error("Only failed workflows can be retried");
  const step = wf.steps.find((s) => s.status === "failed");
  if (step) {
    Object.assign(step, { status: "pending", error: undefined });
    // a send that never got confirmed needs a fresh OK: the user may have found it already went out
    if (TOOLS[step.tool as ToolName]?.risk === "send" && !ctx.doc.idempotency[`${wf.id}:${step.id}`]) step.approved = false;
  }
  log(ctx.doc, { workflowId: wf.id, kind: "system", message: `Retrying: ${wf.title}` });
  setStatus(wf, "running");
  await advance(ctx, wf);
  return wf;
}

const isLater = (step: Step) => typeof step.args.sendAt === "string" && Date.parse(step.args.sendAt) > Date.now();

/** `attachments: ["@files"]` means "the files earlier steps of this plan made". Resolved once, before approval, so the preview is exact. */
function resolveFiles(wf: Workflow, step: Step) {
  const a = step.args.attachments;
  if (!Array.isArray(a) || !a.includes("@files")) return;
  const made = wf.steps.map((s) => (s.result as { fileId?: string } | undefined)?.fileId).filter((x): x is string => !!x);
  step.args = { ...step.args, attachments: [...a.filter((x) => x !== "@files"), ...made] };
}

/** Sends whatever was scheduled and is now due. Runs on app load and from the cron. */
export async function runDue(ctx: Ctx) {
  for (const wf of ctx.doc.workflows.filter((w) => w.status === "scheduled")) {
    const due = wf.steps.filter((s) => s.status === "scheduled" && !isLater(s));
    if (!due.length) continue;
    for (const s of due) s.status = "pending";
    await advance(ctx, wf);
  }
}

function setStatus(wf: Workflow, status: Workflow["status"]) {
  wf.status = status;
  wf.updatedAt = now();
}

/** Points + any new badge, logged so the user sees it in Activity. */
export function reward(doc: UserDoc, event: Parameters<typeof award>[1]) {
  for (const b of award(doc, event)) log(doc, { kind: "reward", ok: true, message: `New badge: ${b.emoji} ${b.name}` });
}

function finish(ctx: Ctx, wf: Workflow, status: "completed" | "failed") {
  setStatus(wf, status);
  if (status === "completed" && wf.steps.some((s) => s.status === "done")) reward(ctx.doc, "workflow");
  log(ctx.doc, { workflowId: wf.id, kind: "system", ok: status === "completed", message: status === "completed" ? `Done: ${wf.title}` : `Stopped: ${wf.title} needs a look` });
}

function requestApproval(doc: UserDoc, wf: Workflow, step: Step) {
  const t = TOOLS[step.tool as ToolName];
  // @ts-expect-error args were validated at plan time against this tool's schema
  const p = t.preview?.(t.args.parse(step.args)) ?? { title: t.label, target: step.description, preview: JSON.stringify(step.args, null, 2), consequence: "" };
  const a: Approval = { id: id(), workflowId: wf.id, stepId: step.id, tool: step.tool, ...p, why: `${wf.title}: ${step.description}`, status: "pending", createdAt: now() };
  doc.approvals.unshift(a);
  step.status = "waiting_approval";
  log(doc, { workflowId: wf.id, kind: "approval", tool: step.tool, message: `Waiting for your OK: ${p.title} → ${p.target}` });
}

export async function decide(ctx: Ctx, approvalId: string, approve: boolean, editedArgs?: Record<string, unknown>) {
  const a = ctx.doc.approvals.find((x) => x.id === approvalId && x.status === "pending");
  if (!a) throw new Error("Approval not found or already decided");
  const wf = ctx.doc.workflows.find((w) => w.id === a.workflowId)!;
  const step = wf.steps.find((s) => s.id === a.stepId)!;
  if (editedArgs) step.args = TOOLS[step.tool as ToolName].args.parse({ ...step.args, ...editedArgs }) as Record<string, unknown>;
  a.status = approve ? "approved" : "rejected";
  a.decidedAt = now();
  step.status = approve ? "pending" : "skipped";
  step.approved = approve;
  log(ctx.doc, { workflowId: wf.id, kind: "approval", tool: step.tool, ok: approve, message: `${approve ? "You approved" : "You skipped"}: ${a.title} → ${a.target}` });
  if (wf.status === "blocked") wf.status = "running";
  await advance(ctx, wf);
  return wf;
}
