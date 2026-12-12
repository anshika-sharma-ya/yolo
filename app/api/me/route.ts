import { disconnect } from "@/lib/google";
import { currentUserId, signOut } from "@/lib/session";
import { deleteDoc, getDoc, withDoc } from "@/lib/store";

/** Download everything yolo holds about you (Google tokens left out: they're secrets, not your data). */
export async function GET() {
  const id = await currentUserId();
  const doc = id && (await getDoc(id));
  if (!doc) return Response.json({ error: "Not signed in" }, { status: 401 });
  const { google, ...rest } = doc;
  const data = { ...rest, google: google ? { connectedAs: google.email ?? "connected" } : null, exportedAt: new Date().toISOString() };
  return new Response(JSON.stringify(data, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": `attachment; filename="yolo-export-${new Date().toISOString().slice(0, 10)}.json"` },
  });
}

/** Erase your account: revoke Google access, delete your data, sign out. */
export async function DELETE() {
  const id = await currentUserId();
  if (!id) return Response.json({ error: "Not signed in" }, { status: 401 });
  await withDoc(id, (doc) => disconnect(doc)).catch(() => {}); // revoke even if Google is unreachable; data goes either way
  await deleteDoc(id);
  await signOut();
  return Response.json({ ok: true });
}
