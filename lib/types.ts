import type { MoneyItem } from "./money";
import type { Rewards } from "./rewards";

// Shared data shapes for the agent: workflows, approvals, activity, tasks.

export type Risk = "read" | "draft" | "write" | "send";

export type StepStatus = "pending" | "waiting_approval" | "scheduled" | "done" | "failed" | "skipped";
export type WorkflowStatus = "running" | "blocked" | "scheduled" | "paused" | "failed" | "completed" | "cancelled";

export type Step = {
  id: string;
  tool: string;
  description: string;
  args: Record<string, unknown>;
  status: StepStatus;
  approved?: boolean;
  attempts: number;
  result?: unknown;
  confirmation?: string; // provider id that proves the action happened
  error?: string;
};

export type Workflow = {
  id: string;
  request: string;
  title: string;
  summary: string;
  kind: string;
  question?: string; // set when yolo needs more info before acting
  status: WorkflowStatus;
  steps: Step[];
  createdAt: string;
  updatedAt: string;
};

export type Approval = {
  id: string;
  workflowId: string;
  stepId: string;
  tool: string;
  title: string;
  target: string;
  preview: string;
  consequence: string;
  why: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedAt?: string;
};

export type ActivityEvent = {
  id: string;
  at: string;
  workflowId?: string;
  kind: "plan" | "tool" | "approval" | "verify" | "error" | "followup" | "system" | "reward";
  message: string;
  tool?: string;
  ok?: boolean;
};

export type Task = {
  id: string;
  title: string;
  due?: string;
  done: boolean;
  source: "user" | "workflow" | "followup";
  workflowId?: string;
  check?: { to: string; after: string }; // follow-up: look for a reply from `to` after `after`
  notified?: boolean;
  moneyId?: string; // reminder for a money & deadlines item
};

export type Email = { id: string; threadId: string; from: string; subject: string; snippet: string; date: string; important: boolean };
export type CalEvent = { id: string; title: string; start: string; end: string; attendees?: string[] };

export type AppStatus = "applied" | "assessment" | "interview" | "offer" | "rejected";
export type Application = { id: string; threadId: string; company: string; role: string; status: AppStatus; nextStep?: string; lastEmailAt: string; updatedAt: string };

export type Feedback = { id: string; at: string; rating: number; text: string };

export type User = { id: string; createdAt: string; inviteCode?: string; name?: string; prefs: string[] };

// Everything that belongs to one user lives in one document, so it can be locked, exported and deleted together.
export type UserDoc = {
  user: User;
  workflows: Workflow[];
  approvals: Approval[];
  activity: ActivityEvent[];
  tasks: Task[];
  feedback: Feedback[];
  idempotency: Record<string, { data: unknown; confirmation?: string }>;
  mock: { inbox: Email[]; events: CalEvent[]; drafts: { id: string; to: string; subject: string; body: string }[]; sent: { id: string; to: string; subject: string; body: string; at: string; files?: string[] }[] };
  google?: { enc: string; email?: string }; // encrypted OAuth tokens
  sweptAt?: string; // last follow-up check
  applications?: Application[]; // optional: documents from before phase 5 don't have it
  brief?: { date: string; data: unknown };
  rewards?: Rewards;
  money?: MoneyItem[]; // today's daily brief, cached so Claude runs once a day
};
