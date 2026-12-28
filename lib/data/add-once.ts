import "server-only";
import { sql } from "@/lib/db";
import type { FormResult } from "@/lib/form-result";

/**
 * Runs an INSERT that adds nothing when an identical record exists. `statement` returns one row with
 * `added`, the number of new records. The adds of one pilot run one after another, so a save that is
 * sent twice, also at the same moment, adds one record.
 */
export async function addOnce(userId:number,statement:ReturnType<typeof sql>):Promise<boolean>{
  const results=await sql.transaction([sql`SELECT pg_advisory_xact_lock(hashtextextended(${`record-add:${userId}`},0))`,statement]) as unknown[];
  return Number((results[1] as Array<{added:number|string}>)[0]?.added)>0;
}

/** The answer to an add that found an identical record, so that a repeated save ends where the first one did. */
export const alreadySaved=(href:string,list:string,hint=""):FormResult=>({success:`This entry is already saved, so it was not added again.${hint?` ${hint}`:""}`,link:{href,label:`Open ${list}`}});
/** An add never changes a record that exists. */
export const alreadyListed=(what:string,href:string,list:string,change="Edit it there"):FormResult=>({error:`${what} is already in your list with other values. ${change}. Nothing was changed.`,link:{href,label:`Open ${list}`}});
