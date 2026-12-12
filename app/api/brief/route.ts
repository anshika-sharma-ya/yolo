import { ctxFor, gatherContext } from "@/lib/engine";
import { makeBrief } from "@/lib/features";
import { withUser } from "@/lib/session";

// Today's brief. Built once a day (Claude writes the headline when a key is set); ?refresh=1 rebuilds it.
export async function GET(req: Request) {
  const refresh = new URL(req.url).searchParams.has("refresh");
  return withUser(async (doc) => {
    const today = new Date().toISOString().slice(0, 10);
    if (!refresh && doc.brief?.date === today) return doc.brief.data;
    const { emails, events } = await gatherContext(ctxFor(doc));
    const data = await makeBrief(doc, emails, events);
    doc.brief = { date: today, data };
    return data;
  });
}
