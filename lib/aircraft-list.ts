import "server-only";
import { sql } from "@/lib/db";
import { REGISTRATION_SEPARATORS,registrationKey,storedRegistration } from "@/lib/aircraft-registration";

export type ListedAircraft={registration:string;active:number|string;billing_basis:string|null};

/** Adds to one pilot's aircraft list run one after another. Run this first in the transaction that adds. */
export const lockAircraftAdds=(userId:number)=>sql`SELECT pg_advisory_xact_lock(hashtextextended(${`aircraft-add:${userId}`},0))`;

/**
 * The pilot's own aircraft with this registration, whichever spelling is stored. The exact spelling comes first.
 * A statement, so that it can run after lockAircraftAdds() in one transaction.
 */
export const listedAircraft=(userId:number,registration:unknown)=>sql`SELECT registration,active,billing_basis FROM aircraft
  WHERE user_id=${userId} AND translate(UPPER(registration),${REGISTRATION_SEPARATORS},'')=${registrationKey(registration)}
  ORDER BY (UPPER(TRIM(registration))=${storedRegistration(registration)}) DESC,id LIMIT 1`;

export async function findListedAircraft(userId:number,registration:unknown){return(await listedAircraft(userId,registration) as ListedAircraft[])[0]}
