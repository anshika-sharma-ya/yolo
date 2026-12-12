import { z } from "zod";
import { withUser } from "@/lib/session";

const Toggle = z.object({ id: z.string(), done: z.boolean() });

// Mark a return/renewal/bill as handled; its open reminder is ticked off too.
export async function PATCH(req: Request) {
  const body = Toggle.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  return withUser((doc) => {
    const item = doc.money?.find((x) => x.id === body.data.id);
    if (!item) throw new Error("Item not found");
    item.done = body.data.done;
    for (const t of doc.tasks.filter((x) => x.moneyId === item.id)) t.done = body.data.done;
    return item;
  });
}
