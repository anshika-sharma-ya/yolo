import { z } from "zod";
import { reward } from "@/lib/engine";
import { unaward } from "@/lib/rewards";
import { withUser } from "@/lib/session";

const Add = z.object({ title: z.string().trim().min(1).max(200), due: z.string().optional() });
const Toggle = z.object({ id: z.string(), done: z.boolean() });

export async function POST(req: Request) {
  const body = Add.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "A task needs a title." }, { status: 400 });
  return withUser((doc) => {
    const task = { id: crypto.randomUUID(), title: body.data.title, due: body.data.due, done: false, source: "user" as const };
    doc.tasks.push(task);
    return task;
  });
}

export async function PATCH(req: Request) {
  const body = Toggle.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  return withUser((doc) => {
    const t = doc.tasks.find((x) => x.id === body.data.id);
    if (!t) throw new Error("Task not found");
    if (t.done !== body.data.done) body.data.done ? reward(doc, "task") : unaward(doc, "task");
    t.done = body.data.done;
    return t;
  });
}
