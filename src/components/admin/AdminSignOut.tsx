"use client";

import { useState } from "react";
import { postAdminAuth } from "./adminAuthClient";

export default function AdminSignOut() {
  const [failed, setFailed] = useState(false);
  async function signOut() {
    try {
      await postAdminAuth("/api/admin/auth/sign-out");
      // A full load on purpose: no admin content may survive in the client router cache.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/admin/login");
    } catch {
      setFailed(true);
    }
  }
  return (
    <button type="button" onClick={signOut} className="hover:text-text-primary">
      {failed ? "Sign out failed — try again" : "Sign out"}
    </button>
  );
}
