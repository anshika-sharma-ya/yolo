import { z } from "zod";
import { ctxFor, log, reward } from "@/lib/engine";
import { withUser } from "@/lib/session";
import { TOOLS } from "@/lib/tools";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), minutes: z.number().int().min(5).max(180), block: z.boolean() }),
  z.object({ action: z.literal("done"), minutes: z.number().int().min(5).max(180) }),
]);

// Focus timer. "start" can block the time on the calendar (the user's tap is the approval); "done" earns points.
export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  return withUser(async (doc) => {
    const b = body.data;
    if (b.action === "done") {
      reward(doc, "focus");
      log(doc, { kind: "reward", ok: true, message: `Focus session done: ${b.minutes} min (+15 points)` });
      return { ok: true };
    }
    if (!b.block) return { ok: true };
    const start = new Date();
    const end = new Date(start.getTime() + b.minutes * 6e4);
    const r = await TOOLS["calendar.create"].run({ ...ctxFor(doc), stepId: crypto.randomUUID() }, { title: "Focus time (yolo)", start: start.toISOString(), end: end.toISOString() });
    log(doc, { kind: "tool", tool: "calendar.create", ok: true, message: `Blocked ${b.minutes} min of focus time on your calendar` });
    return { ok: true, eventId: r.confirmation };
  });
}
