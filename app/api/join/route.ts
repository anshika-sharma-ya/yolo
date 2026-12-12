import { z } from "zod";
import { joinWithInvite } from "@/lib/session";

const Body = z.object({ code: z.string().trim().min(1).max(100) });

export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Enter your invite code" }, { status: 400 });
  // shortcut: no rate limit on guesses; use long random codes (openssl rand -hex 6) until there's a public signup
  const id = await joinWithInvite(body.data.code);
  return id ? Response.json({ ok: true }) : Response.json({ error: "That invite code isn't valid" }, { status: 403 });
}
