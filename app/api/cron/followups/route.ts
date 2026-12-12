import { timingSafeEqual } from "crypto";
import { ctxFor, runDue, sweepFollowUps } from "@/lib/engine";
import { listUserIds, withDoc } from "@/lib/store";

// Background job for every user: follow-up reply checks and scheduled sends. Vercel Cron calls this with  Authorization: Bearer <CRON_SECRET>.
export async function GET(req: Request) {
  const want = `Bearer ${process.env.CRON_SECRET ?? ""}`;
  const got = req.headers.get("authorization") ?? "";
  if (!process.env.CRON_SECRET || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return Response.json({ error: "Not allowed" }, { status: 401 });
  let checked = 0, failed = 0;
  for (const id of await listUserIds()) {
    try {
      await withDoc(id, async (doc) => {
        const ctx = ctxFor(doc);
        if (doc.tasks.some((t) => t.check && !t.done)) await sweepFollowUps(ctx, 0);
        await runDue(ctx); // scheduled sends
      });
      checked++;
    } catch {
      failed++; // one user's broken Google connection must not stop the rest
    }
  }
  return Response.json({ checked, failed });
}
