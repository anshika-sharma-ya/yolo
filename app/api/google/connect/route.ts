import { NextResponse, type NextRequest } from "next/server";
import { authUrl, googleConfigured } from "@/lib/google";
import { ensureUser } from "@/lib/session";

// Starts Google sign-in. The random `state` is kept in a short-lived cookie and checked on return (CSRF).
export async function GET(req: NextRequest) {
  if (!googleConfigured()) return NextResponse.redirect(new URL("/?google=not_configured", req.url));
  if (!(await ensureUser())) return NextResponse.redirect(new URL("/", req.url));
  const state = crypto.randomUUID();
  const res = NextResponse.redirect(authUrl(req.nextUrl.origin, state));
  res.cookies.set("yolo_oauth", state, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/google", maxAge: 600 });
  return res;
}
