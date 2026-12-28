import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ADMIN_SESSION_SECONDS, ADMIN_USER_ID, adminOrigin, getAdminAuth, isAdminAuthConfigured } from "./auth";

/**
 * Server-side access control for the admin: called by every admin page and
 * every /api/admin route, next to the data, not only in src/proxy.ts.
 */

type SessionState = "none" | "password-only" | "verified";

/** "verified" only for a session that itself passed a second factor, on an account with 2FA on, within 12 hours. */
export async function adminSessionState(requestHeaders: Headers): Promise<SessionState> {
  if (!isAdminAuthConfigured()) return "none";
  const result = await getAdminAuth().api.getSession({ headers: requestHeaders });
  if (!result || result.user.id !== ADMIN_USER_ID) return "none";
  const { session, user } = result;
  if (Date.now() - new Date(session.createdAt).getTime() >= ADMIN_SESSION_SECONDS * 1000) return "none";
  return session.twoFactorVerified === true && user.twoFactorEnabled === true ? "verified" : "password-only";
}

/** For admin pages: anyone without a verified session is sent to the login page. */
export async function requireAdminPage(): Promise<void> {
  if ((await adminSessionState(await headers())) !== "verified") redirect("/admin/login");
}

/** CSRF: browsers send Origin on every POST/PUT/PATCH/DELETE; anything but our own origin (or none) is refused. */
export function isForeignOrigin(request: Request): boolean {
  if (request.method === "GET" || request.method === "HEAD") return false;
  return request.headers.get("origin") !== adminOrigin();
}

/** For /api/admin routes: null when allowed, otherwise the response to return. */
export async function adminDenied(request: Request): Promise<Response | null> {
  if (isForeignOrigin(request)) return Response.json({ error: "Request blocked: wrong origin." }, { status: 403 });
  if ((await adminSessionState(request.headers)) !== "verified") {
    return Response.json({ error: "Your admin session has ended. Reload the page and log in again." }, { status: 401 });
  }
  return null;
}
