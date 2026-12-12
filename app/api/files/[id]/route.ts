import { currentUserId } from "@/lib/session";
import { getFile } from "@/lib/store";

// Download a file yolo made for you (resume, slides). Only your own files.
export async function GET(_req: Request, ctx: RouteContext<"/api/files/[id]">) {
  const userId = await currentUserId();
  if (!userId) return Response.json({ error: "Not signed in" }, { status: 401 });
  const f = await getFile(userId, (await ctx.params).id);
  if (!f) return Response.json({ error: "File not found" }, { status: 404 });
  return new Response(new Uint8Array(f.data), { headers: { "content-type": f.mime, "content-disposition": `attachment; filename="${f.name.replace(/[^\w.-]/g, "_")}"` } });
}
