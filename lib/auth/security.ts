import "server-only";
import { sql } from "@/lib/db";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";
import { privacyHash,requestMetadata } from "./session";

export const accountHash=(email:string)=>privacyHash(email.trim().toLowerCase());
export async function loginContext(email:string){await ensureDatabaseOptimizations();const meta=await requestMetadata();return{...meta,emailHash:accountHash(email)};}
const ACCOUNT_LIMIT=8,ADDRESS_LIMIT=30;
/**
 * Counts one sign-in attempt before the password is checked. Returns false, and records nothing,
 * when the account or the address already used up its attempts of the last 15 minutes.
 * The locks make concurrent attempts on one account or address count one after another; they are
 * always taken account first, and are released with the transaction, before the slow password check.
 */
export async function reserveLoginAttempt(emailHash:string,ipHash:string):Promise<boolean>{
  const results=await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`login-account:${emailHash}`},0))`,
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`login-address:${ipHash}`},0))`,
    sql`INSERT INTO auth_login_attempts(email_hash,ip_hash,succeeded) SELECT ${emailHash}::text,${ipHash}::text,FALSE
      WHERE (SELECT COUNT(*) FROM auth_login_attempts WHERE email_hash=${emailHash} AND succeeded=FALSE AND attempted_at>NOW()-INTERVAL '15 minutes')<${ACCOUNT_LIMIT}
        AND (SELECT COUNT(*) FROM auth_login_attempts WHERE ip_hash=${ipHash} AND succeeded=FALSE AND attempted_at>NOW()-INTERVAL '15 minutes')<${ADDRESS_LIMIT}
      RETURNING id`,
  ],{isolationLevel:"ReadCommitted"});
  return Boolean((results[2] as Array<{id:number|string}>)[0]);
}
/** After a successful sign-in: forgets attempts on this account only, never those the same address made on others. */
export async function clearLoginAttempts(emailHash:string){await sql`DELETE FROM auth_login_attempts WHERE email_hash=${emailHash}`;}
/** Key for wrong current-password attempts: one signed-in session, apart from every sign-in counter. */
export const passwordChangeHash=(userId:number,sessionId:string)=>privacyHash(`change-password:${userId}:${sessionId}`);
/**
 * Best-effort cleanup after a successful sign-in. Looks only at the 500 lowest ids (the oldest rows,
 * found through the primary key), so its cost does not grow with the table, and skips locked rows.
 */
export async function pruneLoginAttempts(){
  try{await sql`DELETE FROM auth_login_attempts WHERE id IN (
    SELECT id FROM auth_login_attempts WHERE id IN (SELECT id FROM auth_login_attempts ORDER BY id LIMIT 500) AND attempted_at<NOW()-INTERVAL '7 days' FOR UPDATE SKIP LOCKED
  )`;}catch(error){console.error("login-attempt-cleanup-failed",error);}
}
export async function recordAuthEvent(userId:number|null,eventType:string,details:Record<string,unknown>={}){const meta=await requestMetadata();await sql`INSERT INTO auth_events(user_id,event_type,ip_hash,user_agent,details) VALUES(${userId},${eventType},${meta.ipHash},${meta.userAgent},${JSON.stringify(details)})`;}
