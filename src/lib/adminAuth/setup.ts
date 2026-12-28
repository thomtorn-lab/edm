import { randomUUID } from "node:crypto";
import { db } from "@/db/client";
import { adminAccount, adminUser } from "@/db/schema";
import { ADMIN_USER_ID, getAdminAuth } from "./auth";

export async function adminAccountExists(): Promise<boolean> {
  return (await db.select({ id: adminUser.id }).from(adminUser).limit(1)).length > 0;
}

/** Creates the one admin account. False when it already exists (also for the loser of two simultaneous calls). */
export async function createAdminAccount(email: string, password: string): Promise<boolean> {
  const hash = await (await getAdminAuth().$context).password.hash(password);
  return db.transaction(async (tx) => {
    const created = await tx
      .insert(adminUser)
      .values({ id: ADMIN_USER_ID, name: "Admin", email: email.toLowerCase() })
      .onConflictDoNothing()
      .returning({ id: adminUser.id });
    if (created.length === 0) return false;
    await tx.insert(adminAccount).values({ id: randomUUID(), accountId: ADMIN_USER_ID, providerId: "credential", userId: ADMIN_USER_ID, password: hash });
    return true;
  });
}
