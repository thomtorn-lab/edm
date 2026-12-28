import { ADMIN_AUTH_BASE_PATH, getAdminAuth, isAdminAuthConfigured } from "@/lib/adminAuth/auth";
import { adminDenied, isForeignOrigin } from "@/lib/adminAuth/guard";

/**
 * Better Auth, narrowed to what the admin login uses. Everything else the
 * library offers (sign-up, turning 2FA off, reading the TOTP secret, account
 * changes …) is a 404 here, so a new endpoint in a later version is not
 * exposed by an upgrade.
 */
const BEFORE_LOGIN = new Set([
  "/sign-in/email",
  "/two-factor/enable",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/sign-out",
]);
const VERIFIED_ONLY = new Set(["/two-factor/generate-backup-codes"]);

export async function POST(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname.slice(ADMIN_AUTH_BASE_PATH.length);
  if (!BEFORE_LOGIN.has(path) && !VERIFIED_ONLY.has(path)) return Response.json({ error: "Not found." }, { status: 404 });
  if (isForeignOrigin(request)) return Response.json({ error: "Request blocked: wrong origin." }, { status: 403 });
  if (!isAdminAuthConfigured()) return Response.json({ error: "Admin login is not configured." }, { status: 503 });
  if (VERIFIED_ONLY.has(path)) {
    const denied = await adminDenied(request);
    if (denied) return denied;
  }
  const response = await getAdminAuth().handler(request);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
