import "server-only";
import { createHash } from "node:crypto";
import { sql } from "@/lib/db";
import { parsePilotPreferences,type PilotPreferences } from "@/lib/logbook-print";

type SettingsRow={timezone?:string;currency?:string;home_airport?:string;default_role?:string;preferences_json?:unknown;display_name?:string;row_xmin?:string|null};
export type AccountSettings={displayName:string;timezone:string;currency:string;homeAirport:string;defaultRole:string;defaultEvidence:string};
const ATTEMPTS=20;
/** Writers that met once would meet again without a random pause, so the pause grows and differs. */
const backOff=(attempt:number)=>new Promise(resolve=>setTimeout(resolve,Math.random()*Math.min(400,20*2**attempt)));

/**
 * Changes some of the pilot's preferences and keeps the rest. All preferences share one JSON value, so
 * the change is written only onto the value it was made from; if that changed meanwhile, it is made again
 * from the new one. `change` returns null when there is nothing to do.
 */
export async function updatePreferences(userId:number,change:(preferences:PilotPreferences)=>PilotPreferences|null):Promise<PilotPreferences>{
  for(let attempt=0;attempt<ATTEMPTS;attempt+=1){
    const rows=await sql`SELECT preferences_json,xmin::text row_xmin FROM user_settings WHERE user_id=${userId}` as SettingsRow[];
    const current=parsePilotPreferences(rows[0]?.preferences_json),next=change(current);
    if(!next)return current;
    const saved=await sql`INSERT INTO user_settings(user_id,timezone,currency,home_airport,default_role,preferences_json,created_at,updated_at)
      VALUES(${userId},'Europe/Prague','CZK','','PIC',${JSON.stringify(next)},NOW(),NOW())
      ON CONFLICT(user_id) DO UPDATE SET preferences_json=EXCLUDED.preferences_json,updated_at=NOW()
        WHERE user_settings.xmin::text=${rows[0]?.row_xmin??""}
      RETURNING user_id` as Array<{user_id:number|string}>;
    if(saved[0])return next;
    await backOff(attempt);
  }
  throw new Error("Preferences kept changing while they were being saved.");
}

const settingsVersion=(row:SettingsRow)=>createHash("sha256").update(JSON.stringify([row.display_name,row.timezone,row.currency,row.home_airport,row.default_role,parsePilotPreferences(row.preferences_json).default_evidence??""].map(value=>String(value??"")))).digest("hex").slice(0,32);
const accountRow=async(userId:number)=>(await sql`SELECT u.display_name,s.timezone,s.currency,s.home_airport,s.default_role,s.preferences_json,s.xmin::text row_xmin FROM users u LEFT JOIN user_settings s ON s.user_id=u.id WHERE u.id=${userId}` as SettingsRow[])[0]??{};

/** Identifies what the general settings form shows. Appearance and other preferences are not part of it. */
export async function accountSettingsVersion(userId:number){return settingsVersion(await accountRow(userId))}

/** Saves the general settings form, unless one of its values changed after the form was opened. */
export async function saveAccountSettingsIfCurrent(userId:number,version:string|null,settings:AccountSettings):Promise<{saved:true;version:string}|{saved:false}>{
  for(let attempt=0;attempt<ATTEMPTS;attempt+=1){
    const row=await accountRow(userId);
    if(settingsVersion(row)!==version)return{saved:false};
    const preferences=JSON.stringify({...parsePilotPreferences(row.preferences_json),default_evidence:settings.defaultEvidence});
    const saved=await sql`WITH saved AS(
        INSERT INTO user_settings(user_id,timezone,currency,home_airport,default_role,preferences_json,created_at,updated_at)
        VALUES(${userId},${settings.timezone},${settings.currency},${settings.homeAirport},${settings.defaultRole},${preferences},NOW(),NOW())
        ON CONFLICT(user_id) DO UPDATE SET timezone=EXCLUDED.timezone,currency=EXCLUDED.currency,home_airport=EXCLUDED.home_airport,default_role=EXCLUDED.default_role,preferences_json=EXCLUDED.preferences_json,updated_at=NOW()
          WHERE user_settings.xmin::text=${row.row_xmin??""}
        RETURNING user_id
      )
      UPDATE users SET display_name=${settings.displayName},updated_at=NOW() WHERE id=${userId} AND EXISTS(SELECT 1 FROM saved) RETURNING id` as Array<{id:number|string}>;
    if(saved[0])return{saved:true,version:await accountSettingsVersion(userId)};
    await backOff(attempt);
  }
  throw new Error("Settings kept changing while they were being saved.");
}
