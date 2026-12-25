import "server-only";

import { createTrainingPrivacyErasureAssertion } from "@/lib/auth/training-identity";
import { sql } from "@/lib/db";
import { resolveAccountEntitlementSnapshot } from "@/lib/entitlement-ledger";
import { hasAccountEntitlement } from "@/lib/entitlements";

function trainingOrigin():URL{
  const configured=process.env.TRAINING_APP_URL?.trim();
  if(!configured)throw new Error("TRAINING_APP_URL is not configured.");
  const url=new URL(configured);
  if(process.env.NODE_ENV==="production"&&url.protocol!=="https:")throw new Error("TRAINING_APP_URL must use HTTPS in production.");
  return url;
}

/**
 * Whether FlyTally Training may hold data of this pilot, so that its erasure must be confirmed first.
 * An own Training entitlement counts even after it expired or was revoked, because progress may remain.
 * Access that a release stage or role gives to everyone counts only where a Training app is connected:
 * the hand-off in app/api/auth/training/start needs one, and Logbook does not record who used it.
 */
export async function trainingErasureRequired(userId:number,role:"admin"|"user"):Promise<boolean>{
  const access=await resolveAccountEntitlementSnapshot(userId,role);
  const own=await sql`SELECT 1 FROM account_entitlements WHERE user_id=${userId} AND entitlement_key='training.access' LIMIT 1`;
  return Boolean(own[0])||(hasAccountEntitlement(access,"training.access")&&Boolean(process.env.TRAINING_APP_URL?.trim()));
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
