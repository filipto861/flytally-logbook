import "server-only";

import { createTrainingPrivacyErasureAssertion } from "@/lib/auth/training-identity";
import { sql } from "@/lib/db";
import { ensureV290Schema } from "@/lib/v290-schema";

function trainingOrigin():URL{
  const configured=process.env.TRAINING_APP_URL?.trim();
  if(!configured)throw new Error("TRAINING_APP_URL is not configured.");
  const url=new URL(configured);
  if(process.env.NODE_ENV==="production"&&url.protocol!=="https:")throw new Error("TRAINING_APP_URL must use HTTPS in production.");
  return url;
}

/**
 * Whether Training must confirm its erasure before the account is deleted. Logbook does not record who used
 * Training, so with a connected Training app the answer is always yes. Without one there is nobody to ask, and
 * only a Training entitlement of the pilot's own (also an expired or revoked one) still blocks the deletion.
 */
export async function trainingErasureRequired(userId:number):Promise<boolean>{
  if(process.env.TRAINING_APP_URL?.trim())return true;
  await ensureV290Schema();
  const own=await sql`SELECT 1 FROM account_entitlements WHERE user_id=${userId} AND entitlement_key='training.access' LIMIT 1`;
  return Boolean(own[0]);
}

/**
 * Main account deletion fails closed on this handoff. Training progress has no
 * aviation-record retention reason, and deleting the Logbook identity first
 * would otherwise strand the user without self-service access to that data.
 */
export async function eraseTrainingDataForAccount(accountSubject:string):Promise<void>{
  const target=new URL("/api/internal/privacy/erase",trainingOrigin());
  const assertion=createTrainingPrivacyErasureAssertion(accountSubject);
  const response=await fetch(target,{
    method:"POST",
    headers:{authorization:`FlyTally-Privacy ${assertion}`},
    cache:"no-store",
    signal:AbortSignal.timeout(10_000),
  });
  if(!response.ok)throw new Error(`Training privacy erasure failed with HTTP ${response.status}.`);
}
