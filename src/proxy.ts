import { NextResponse, type NextRequest } from "next/server";
import { isValidAdminBasicAuth } from "@/lib/adminAuth/basicAuth";

/**
 * Outer gate: HTTP Basic Auth on /admin and /api/admin/*. If ADMIN_USERNAME
 * or ADMIN_PASSWORD is unset, access is denied outright (fail closed).
 *
 * This is an extra layer, not the access control. Next.js does not treat
 * Proxy as an authorization boundary, so every admin page and route checks
 * the two-factor admin session itself (src/lib/adminAuth/guard.ts). Basic
 * Auth stays until the owner has confirmed that the new login works.
 *
 * /api/sync/[source] is NOT covered here — it has its own, separate
 * x-sync-token check (see that route) so the GitHub Actions scheduler can
 * call it without a browser-style Basic Auth prompt.
 */

function unauthorized(): Response {
  return new Response("Authentication required.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Nattefrekvens admin", charset="UTF-8"' },
  });
}

export function proxy(request: NextRequest): Response {
  if (!isValidAdminBasicAuth(request.headers.get("authorization"))) {
    return unauthorized();
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/admin", "/admin/:path*", "/api/admin/:path*"],
};
