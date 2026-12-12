import { z } from "zod";
import { composeEmail } from "@/lib/features";
import { withUser } from "@/lib/session";

const Body = z.object({ to: z.string().trim().max(320).default(""), prompt: z.string().trim().min(2).max(2000), channel: z.enum(["email", "whatsapp"]).default("email") });

// AI writes the email; nothing is sent here. The user reviews it and taps Send (POST /api/compose/send).
export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Add who it's to and what it should say" }, { status: 400 });
  return withUser(async (doc) => {
    return composeEmail({ ...body.data, prefs: doc.user.prefs, name: doc.user.name });
  });
}
