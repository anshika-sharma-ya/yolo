import { z } from "zod";
import { composeEmail } from "@/lib/features";
import { withUser } from "@/lib/session";

const Body = z.object({ to: z.string().trim().min(3).max(320), prompt: z.string().trim().min(2).max(2000) });

// AI writes the email; nothing is sent here. The user reviews it and taps Send (POST /api/compose/send).
export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Add who it's to and what it should say" }, { status: 400 });
  return withUser(async (doc) => {
    return composeEmail({ to: body.data.to, prompt: body.data.prompt, prefs: doc.user.prefs, name: doc.user.name });
  });
}
