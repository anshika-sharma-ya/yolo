import { z } from "zod";
import { ctxFor, decide } from "@/lib/engine";
import { withUser } from "@/lib/session";

const Body = z.object({ approve: z.boolean(), args: z.record(z.string(), z.unknown()).optional() });

export async function POST(req: Request, ctx: RouteContext<"/api/approvals/[id]">) {
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  return withUser((doc) => decide(ctxFor(doc), id, body.data.approve, body.data.args));
}
