import { NextRequest, NextResponse } from "next/server";

// Per-request nonce CSP: scripts must carry the nonce (Next.js applies it to its own
// inline bootstrap scripts when the request carries a Content-Security-Policy header).
// 'unsafe-inline' and 'unsafe-eval' are not allowed for scripts.
function buildCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https:",
    "worker-src 'self' blob:",
    "media-src 'self' blob: https:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'"
  ].join("; ");
}

export function proxy(request: NextRequest): NextResponse {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete("x-atmos-pathname");
  requestHeaders.delete("x-atmos-search");
  requestHeaders.set("x-atmos-pathname", request.nextUrl.pathname);
  requestHeaders.set("x-atmos-search", request.nextUrl.searchParams.toString());
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders
    }
  });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|mp3|wav|ogg|woff2?)$).*)"
  ]
};
