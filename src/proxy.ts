import { NextResponse, type NextRequest } from "next/server";
import { isValidAdminBasicAuth } from "@/lib/adminAuth/basicAuth";

/**
 * HTTP Basic Auth on one route only: creating the admin account, which has no
 * session to check yet. Without it, whoever came first after a reset could
 * claim the account. If ADMIN_USERNAME or ADMIN_PASSWORD is unset, access is
 * denied outright (fail closed).
 *
 * Every other admin page and route checks the two-factor admin session itself
 * (src/lib/adminAuth/guard.ts); Next.js does not treat Proxy as an
 * authorization boundary.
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
  matcher: ["/api/admin/setup"],
};
