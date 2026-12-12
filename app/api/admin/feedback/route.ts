import { timingSafeEqual } from "crypto";
import { getDoc, listUserIds } from "@/lib/store";

// Beta feedback from every user, newest first. Call with header  x-admin-key: <YOLO_ADMIN_KEY>
export async function GET(req: Request) {
  const want = process.env.YOLO_ADMIN_KEY ?? "";
  const got = req.headers.get("x-admin-key") ?? "";
  if (want.length < 16 || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return Response.json({ error: "Not allowed" }, { status: 403 });
  const docs = await Promise.all((await listUserIds()).map(getDoc));
  const feedback = docs.flatMap((d) => (d ? d.feedback.map((f) => ({ ...f, user: d.user.id.slice(0, 8), invite: d.user.inviteCode })) : [])).sort((a, b) => b.at.localeCompare(a.at));
  const avg = feedback.length ? feedback.reduce((s, f) => s + f.rating, 0) / feedback.length : null;
  return Response.json({ users: docs.length, responses: feedback.length, averageRating: avg && Math.round(avg * 10) / 10, feedback });
}
