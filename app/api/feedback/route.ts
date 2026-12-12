import { z } from "zod";
import { withUser } from "@/lib/session";

const Body = z.object({ rating: z.number().int().min(1).max(5), text: z.string().trim().max(2000).default("") });

export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Pick a rating from 1 to 5" }, { status: 400 });
  return withUser((doc) => {
    doc.feedback.push({ id: crypto.randomUUID(), at: new Date().toISOString(), ...body.data });
    return { ok: true };
  });
}
