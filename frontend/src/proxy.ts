import { NextResponse, type NextRequest } from "next/server";

import { APP_KEY_HEADER } from "@/lib/api";

/**
 * With NEXT_PUBLIC_APP_KEY set, /api/* answers only requests carrying it,
 * which the app sends on every call. The key ships in the app's JavaScript,
 * so this stops drive-by writes, not someone who reads the bundle.
 */
export function proxy(request: NextRequest) {
  const key = process.env.NEXT_PUBLIC_APP_KEY;
  if (!key || request.nextUrl.pathname === "/api/health") return NextResponse.next();
  if (request.headers.get(APP_KEY_HEADER) === key) return NextResponse.next();
  return NextResponse.json({ detail: "Unauthorized" }, { status: 401 });
}

export const config = { matcher: "/api/:path*" };
