// Workflow state machine: understand → plan → prepare → approve → execute.
// shortcut: no retries, provider verification or follow-ups yet; those arrive in phase 3
import { makePlan } from "./planner";
import { isTool, needsApproval, TOOLS, type Ctx, type ToolName } from "./tools";
import type { ActivityEvent, Approval, CalEvent, Email, Step, UserDoc, Workflow } from "./types";

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();

export const ctxFor = (doc: UserDoc): Ctx => ({ doc });

export function log(doc: UserDoc, e: Omit<ActivityEvent, "id" | "at">) {
  doc.activity.unshift({ id: id(), at: now(), ...e });
  doc.activity.length = Math.min(doc.activity.length, 500);
}

async function runTool(ctx: Ctx, wfId: string | undefined, step: Pick<Step, "tool" | "args" | "description">) {
  const name = step.tool as ToolName;
  const t = TOOLS[name];
  try {
    // @ts-expect-error args are validated against this tool's own schema
    const r = await t.run(ctx, t.args.parse(step.args));
    log(ctx.doc, { workflowId: wfId, kind: "tool", tool: name, ok: true, message: `${t.label}: ${step.description}` });
    return r;
  } catch (e) {
    log(ctx.doc, { workflowId: wfId, kind: "error", tool: name, ok: false, message: `${t.label} failed: ${(e as Error).message}` });
    throw e;
  }
}

export async function gatherContext(ctx: Ctx) {
  const [mail, cal] = await Promise.all([
    runTool(ctx, undefined, { tool: "gmail.search", args: {}, description: "Look at important recent email" }).catch(() => ({ data: [] })),
    runTool(ctx, undefined, { tool: "calendar.list", args: { days: 7 }, description: "Look at the next 7 days" }).catch(() => ({ data: [] })),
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
    for (const d of dropped) log(doc, { workflowId: wf.id, kind: "error", ok: false, message: `Rejected an invalid step: ${d}` });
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
    if (!isTool(step.tool)) {
      Object.assign(step, { status: "failed", error: "Unknown tool" });
      return finish(ctx, wf, "failed");
    }
    if (needsApproval(step.tool) && !step.approved) {
      requestApproval(ctx.doc, wf, step);
      return setStatus(wf, "blocked");
    }
    step.attempts++;
    try {
      const r = await runTool(ctx, wf.id, step);
      Object.assign(step, { status: "done", result: r.data, confirmation: r.confirmation });
    } catch (e) {
      Object.assign(step, { status: "failed", error: (e as Error).message });
      return finish(ctx, wf, "failed");
    }
  }
  finish(ctx, wf, "completed");
}

function setStatus(wf: Workflow, status: Workflow["status"]) {
  wf.status = status;
  wf.updatedAt = now();
}

function finish(ctx: Ctx, wf: Workflow, status: "completed" | "failed") {
  setStatus(wf, status);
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
