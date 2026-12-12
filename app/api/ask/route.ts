import { z } from "zod";
import { ctxFor, startWorkflow } from "@/lib/engine";
import { withUser } from "@/lib/session";

const Body = z.object({ request: z.string().trim().min(2).max(2000), answerTo: z.string().optional() });

export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Tell yolo what you need (2–2000 characters)." }, { status: 400 });
  return withUser(async (doc) => {
    let request = body.data.request;
    // answering a clarifying question: replan the original request with the answer added
    const prev = body.data.answerTo && doc.workflows.find((w) => w.id === body.data.answerTo && w.question);
    if (prev) {
      request = `${prev.request}\n(${prev.question} → ${request})`;
      prev.status = "cancelled";
    }
    return startWorkflow(ctxFor(doc), request);
  });
}
