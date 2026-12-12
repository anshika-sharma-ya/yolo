import { z } from "zod";
import { smartReplies } from "@/lib/features";
import { withUser } from "@/lib/session";

const Body = z.object({ id: z.string(), threadId: z.string(), from: z.string(), subject: z.string(), snippet: z.string(), date: z.string(), important: z.boolean() });

// Three one-tap reply suggestions for an email from the brief. Nothing is sent here.
export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  return withUser(async (doc) => ({ replies: await smartReplies(body.data, doc.user.prefs) }));
}
