import { ctxFor } from "@/lib/engine";
import { ensureUser } from "@/lib/session";
import { withDoc } from "@/lib/store";
import { TOOLS } from "@/lib/tools";
import type { CalEvent } from "@/lib/types";

export async function GET() {
  const id = await ensureUser();
  return Response.json(
    await withDoc(id, async (doc) => ({
      user: { name: doc.user.name ?? "there", prefs: doc.user.prefs },
      claude: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
      workflows: doc.workflows.slice(0, 30),
      approvals: doc.approvals.filter((a) => a.status === "pending"),
      activity: doc.activity.slice(0, 100),
      tasks: doc.tasks,
      agenda: (await TOOLS["calendar.list"].run(ctxFor(doc), { days: 7 })).data as CalEvent[],
    })),
  );
}
