import { timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  // timingSafeEqual throws on a length mismatch rather than returning
  // false, so pad both to the same length first — comparing against a
  // same-length buffer keeps the comparison itself constant-time even when
  // the inputs aren't, at the cost of leaking only the length difference.
  const maxLen = Math.max(aBuf.length, bBuf.length, 1);
  const aPadded = Buffer.concat([aBuf], maxLen);
  const bPadded = Buffer.concat([bBuf], maxLen);
  return aBuf.length === bBuf.length && timingSafeEqual(aPadded, bPadded);
}

/** True when the header carries ADMIN_USERNAME / ADMIN_PASSWORD. Unset credentials never match (fail closed). */
export function isValidAdminBasicAuth(authHeader: string | null): boolean {
  const expectedUser = process.env.ADMIN_USERNAME;
  const expectedPass = process.env.ADMIN_PASSWORD;
  if (!expectedUser || !expectedPass) return false;
  if (!authHeader?.startsWith("Basic ")) return false;

  const decoded = Buffer.from(authHeader.slice("Basic ".length), "base64").toString("utf-8");
  const separatorIdx = decoded.indexOf(":");
  const user = separatorIdx === -1 ? decoded : decoded.slice(0, separatorIdx);
  const pass = separatorIdx === -1 ? "" : decoded.slice(separatorIdx + 1);
  return safeEqual(user, expectedUser) && safeEqual(pass, expectedPass);
}
