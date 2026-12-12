import { NextResponse, type NextRequest } from "next/server";
import { connect } from "@/lib/google";
import { log } from "@/lib/engine";
import { currentUserId } from "@/lib/session";
import { withDoc } from "@/lib/store";

export async function GET(req: NextRequest) {
  const back = (result: string) => {
    const res = NextResponse.redirect(new URL(`/?google=${result}`, req.url));
    res.cookies.delete({ name: "yolo_oauth", path: "/api/google" });
    return res;
  };
  const q = req.nextUrl.searchParams;
  const state = req.cookies.get("yolo_oauth")?.value;
  const userId = await currentUserId();
  if (!state || state !== q.get("state") || !userId) return back("expired");
  if (q.get("error") || !q.get("code")) return back("denied");
  try {
    await withDoc(userId, async (doc) => {
      await connect(doc, q.get("code")!, req.nextUrl.origin);
      log(doc, { kind: "system", ok: true, message: `Connected Google (${doc.google?.email ?? "your account"}). yolo now uses your real inbox and calendar.` });
    });
    return back("connected");
  } catch (e) {
    console.error("google callback", e);
    return back("failed");
  }
}
