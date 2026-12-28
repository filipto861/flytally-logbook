import "server-only";
import { sql } from "@/lib/db";

export type SignatureHistoryEntry=Record<string,unknown>&{newest:boolean};

/**
 * Every signature and every revocation of one flight of this pilot, oldest first. It also answers for a flight
 * that was removed. The newest entry of a verification is its present state; the ones before it are kept as they were.
 */
export async function flightSignatureHistory(userId:number,flightId:number):Promise<SignatureHistoryEntry[]>{
  return await sql`SELECT h.*,u.display_name signer_name,h.id=MAX(h.id) OVER(PARTITION BY h.verification_id) newest
    FROM flight_verification_history h LEFT JOIN users u ON u.id=h.signer_user_id
    WHERE h.flight_user_id=${userId} AND h.flight_id=${flightId} ORDER BY h.record_revision,h.id` as SignatureHistoryEntry[];
}

/** Says what the status alone would not: that a later entry replaced this one, or that older ones may be missing. */
export function signatureEntryNote(entry:SignatureHistoryEntry):string{
  return[entry.newest?"":"Earlier entry. A later entry below shows what happened next.",
    entry.origin==="migrated"?"State found when FlyTally began to keep this history. An earlier revocation of the same signature may not be shown.":""].filter(Boolean).join(" ");
}
