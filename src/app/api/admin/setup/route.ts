import { ADMIN_PASSWORD_MIN_LENGTH, isAdminAuthConfigured } from "@/lib/adminAuth/auth";
import { isValidAdminBasicAuth } from "@/lib/adminAuth/basicAuth";
import { isForeignOrigin } from "@/lib/adminAuth/guard";
import { createAdminAccount } from "@/lib/adminAuth/setup";

/**
 * One-time creation of the admin account. There is no session yet, so this
 * is the one admin route that relies on the setup credentials (ADMIN_USERNAME/ADMIN_PASSWORD) —
 * checked here as well, not only in src/proxy.ts. Once the account exists it
 * always answers 409; two-factor is then set up on the login page.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isValidAdminBasicAuth(request.headers.get("authorization"))) return Response.json({ error: "Authentication required." }, { status: 401 });
  if (isForeignOrigin(request)) return Response.json({ error: "Request blocked: wrong origin." }, { status: 403 });
  if (!isAdminAuthConfigured()) return Response.json({ error: "Admin login is not configured." }, { status: 503 });

  const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return Response.json({ error: "Enter a valid email address." }, { status: 400 });
  if (password.length < ADMIN_PASSWORD_MIN_LENGTH || password.length > 128) {
    return Response.json({ error: `Use a password of ${ADMIN_PASSWORD_MIN_LENGTH}–128 characters.` }, { status: 400 });
  }
  if (!(await createAdminAccount(email, password))) return Response.json({ error: "The admin account already exists." }, { status: 409 });
  return Response.json({ ok: true });
}
