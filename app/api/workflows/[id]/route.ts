import { z } from "zod";
import { control, ctxFor } from "@/lib/engine";
import { withUser } from "@/lib/session";

const Body = z.object({ action: z.enum(["retry", "cancel"]) });

export async function POST(req: Request, ctx: RouteContext<"/api/workflows/[id]">) {
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  return withUser((doc) => control(ctxFor(doc), id, body.data.action));
}
