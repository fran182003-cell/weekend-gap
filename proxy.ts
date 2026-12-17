// Unknown tickers answer a real 404 (v3 #10). The ticker page streams its shell before it reads the ticker, so a
// notFound() inside it still sends 200; here the symbol is checked before any rendering and an unknown one is
// rewritten to a path that does not exist, which renders the app's own 404 page with status 404.
import { NextResponse, type NextRequest } from "next/server";

import { parseTicker } from "@/lib/api/params";

export function proxy(request: NextRequest) {
  let symbol = "";
  try {
    symbol = decodeURIComponent(request.nextUrl.pathname.split("/")[2] ?? "");
  } catch {
    // Malformed percent-encoding (`/t/%E0%A4%A`): not a ticker.
  }
  if (parseTicker(symbol).ok) return NextResponse.next();
  return NextResponse.rewrite(new URL("/ticker-not-found", request.url));
}

export const config = { matcher: "/t/:symbol" };
