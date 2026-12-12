import { z } from "zod";
import { ctxFor, sendNow } from "@/lib/engine";
import { withUser } from "@/lib/session";

const Body = z.object({
  to: z.string(),
  subject: z.string().max(300),
  body: z.string().min(1).max(20000),
  threadId: z.string().optional(),
  followUpDays: z.number().int().min(1).max(14).optional(),
  sendAt: z.string().optional(),
});

// The user tapped Send on an email they just reviewed: that tap is the approval.
export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "The email needs a recipient and a message" }, { status: 400 });
  return withUser((doc) => sendNow(ctxFor(doc), body.data));
}
