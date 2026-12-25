import { FLIGHT_PURPOSES } from "./flight-purpose.ts";

export const PURPOSE_MIGRATION_NAME="flight purpose codes preserved";

/**
 * Migration 22 exists only as sql/migrations/v22-migrate.sql; the runtime never creates it.
 * A registry row alone is no evidence: the installed trigger function must name every code that
 * lib/flight-purpose.ts can write, or the database would refuse or lose a training record.
 */
export function assertFlightPurposeSchema(migrationName:string,functionBody:unknown):void{
  const body=String(functionBody??""),missing=FLIGHT_PURPOSES.map(item=>item.code).filter(code=>!body.includes(`'${code}'`));
  if(migrationName!==PURPOSE_MIGRATION_NAME||missing.length)throw new Error(`Flight purpose schema v22 is registered but does not match the application${missing.length?`: ${missing.join(", ")}`:""}.`);
}
