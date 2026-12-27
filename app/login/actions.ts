"use server";

import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { hashPassword,passwordNeedsRehash,verifyAccountPassword } from "@/lib/auth/password";
import { createSession, destroySession } from "@/lib/auth/session";
import { clearLoginAttempts,loginContext,pruneLoginAttempts,recordAuthEvent,reserveLoginAttempt } from "@/lib/auth/security";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";
import { safeLocalReturnTo } from "@/lib/auth/return-to";

/** `email` is what was typed, so that a refused sign-in keeps it. The password is never sent back. */
type LoginState = { error?: string; email?: string };

export async function login(_: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 254);
  const password = String(formData.get("password") ?? "");
  const returnTo = safeLocalReturnTo(formData.get("returnTo"));
  if (!email || !password) return { error: "Enter your email and password.", email };
  await ensureDatabaseOptimizations();
  const context=await loginContext(email);
  if(!await reserveLoginAttempt(context.emailHash,context.ipHash))return{error:"Sign-in is temporarily unavailable. Please wait 15 minutes and try again.",email};

  const rows = await sql`
    SELECT u.id, u.role, c.password_hash
    FROM users u
    JOIN user_credentials c ON c.user_id = u.id
    WHERE u.active = 1 AND LOWER(BTRIM(u.email)) = ${email}
    LIMIT 1
  ` as Array<{ id: number | string; role: string; password_hash: string }>;
  const user = rows[0];
  const verified = await verifyAccountPassword(password, user?.password_hash);
  if (!user || !verified) {
    // Deliberately use one generic message to avoid account enumeration.
    return { error: "Invalid email or password.", email };
  }

  const userId = Number(user.id);
  const upgraded=passwordNeedsRehash(user.password_hash)?await hashPassword(password):null;
  if(upgraded)await sql`UPDATE user_credentials SET password_hash=${upgraded},last_login_at=NOW(),updated_at=NOW() WHERE user_id=${userId}`;
  else await sql`UPDATE user_credentials SET last_login_at=NOW() WHERE user_id=${userId}`;
  await clearLoginAttempts(context.emailHash);
  await pruneLoginAttempts();
  await createSession(userId, user.role === "admin" ? "admin" : "user");
  await recordAuthEvent(userId,"password_login");
  redirect(returnTo);
}

export async function logout() {
  await destroySession();
  redirect("/login?signedOut=1");
}
