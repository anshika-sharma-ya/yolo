import { aiName } from "@/lib/ai";
import { ctxFor, runDue, sweepFollowUps } from "@/lib/engine";
import { googleConfigured } from "@/lib/google";
import { ensureUser } from "@/lib/session";
import { withDoc } from "@/lib/store";
import { TOOLS } from "@/lib/tools";
import type { CalEvent } from "@/lib/types";

export async function GET() {
  const id = await ensureUser();
  if (!id) return Response.json({ error: "yolo is invite-only right now", invite: true }, { status: 401 });
  return Response.json(
    await withDoc(id, async (doc) => {
      const ctx = ctxFor(doc);
      await sweepFollowUps(ctx);
      await runDue(ctx);
      const agenda = await TOOLS["calendar.list"].run(ctx, { days: 7, pastDays: 0 }).then((r) => r.data as CalEvent[]).catch(() => null);
      return {
        user: { name: doc.user.name ?? "there", prefs: doc.user.prefs },
        ai: aiName(),
        google: { available: googleConfigured(), email: doc.google ? (doc.google.email ?? "connected") : null },
        workflows: doc.workflows.slice(0, 30),
        approvals: doc.approvals.filter((a) => a.status === "pending"),
        activity: doc.activity.slice(0, 100),
        tasks: doc.tasks,
        applications: doc.applications ?? [],
        money: doc.money ?? [],
        rewards: doc.rewards ?? { points: 0, streak: 0, best: 0, counts: {}, badges: [] },
        agenda: agenda ?? [],
        agendaError: agenda === null,
      };
    }),
  );
}
