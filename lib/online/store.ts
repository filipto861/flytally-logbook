import "server-only";
import { findListedAircraft } from "@/lib/aircraft-list";
import { registrationKey,storedRegistration } from "@/lib/aircraft-registration";
import { catalogAirfieldsNear } from "@/lib/airport-catalog";
import { haversineKm } from "@/lib/track-processing";
import { preview,type Preview } from "./preview.ts";
import { setTimeout as wait } from "node:timers/promises";
import { sql } from "@/lib/db";
import { collect, fetchJson, resolveHex, type RequestJson, type Report } from "./providers.ts";
import { csv, dayMs, dayStart, flights, hexCode, mergeFixes, sources, type Fix, type Target } from "./track.ts";

let ready:Promise<void>|undefined;
export function ensureInbox(){
  return ready??=sql.transaction([
    sql`SELECT pg_advisory_xact_lock(318122906)`,
    sql`CREATE TABLE IF NOT EXISTS online_aircraft (
      connection_id bigserial PRIMARY KEY, aircraft_id bigint REFERENCES aircraft(id) ON DELETE CASCADE,
      registration_key text NOT NULL, UNIQUE(user_id,registration_key),
      user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      registration text NOT NULL, hex text NOT NULL, watching boolean NOT NULL DEFAULT false,
      checked_at timestamptz DEFAULT now(), report text NOT NULL DEFAULT '', CHECK(NOT watching OR aircraft_id IS NOT NULL)
    )`,
    sql`CREATE TABLE IF NOT EXISTS online_days (
      id bigserial PRIMARY KEY, connection_id bigint NOT NULL REFERENCES online_aircraft(connection_id) ON DELETE CASCADE,
      user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day date NOT NULL, revision integer NOT NULL DEFAULT 1, points jsonb NOT NULL DEFAULT '[]',
      sections jsonb NOT NULL DEFAULT '[]', reviewed jsonb NOT NULL DEFAULT '[]',
      expires_at timestamptz NOT NULL DEFAULT NOW()+interval '14 days',
      report text NOT NULL DEFAULT '', archived boolean NOT NULL DEFAULT false, UNIQUE(connection_id,day)
    )`,
    sql`CREATE INDEX IF NOT EXISTS online_inbox_owner ON online_days(user_id,day DESC)`,
    sql`CREATE TABLE IF NOT EXISTS online_cooldown (scope text PRIMARY KEY, until_at timestamptz NOT NULL)`
  ]).then(()=>{}).catch(error=>{ready=undefined;throw error});
}

export type Watch={userId:number;connectionId:number;registration:string;hex:string};
export type Section={preview:Preview;start:number;end:number;count:number;sources:string[];gaps:number};
type Review={start:number;end:number;state:"added"|"dismissed"};
type Day={id:string;day:string;report:string;revision:number;sections:Section[];reviewed:Review[];registration:string};
export type InboxTrack={id:string;revision:number;index:number;registration:string;name:string;text:string;source:string};
export const overlaps=(a:{start:number;end:number},b:{start:number;end:number})=>a.start<=b.end&&b.start<=a.end;

export async function listInbox(userId:number,result=""){
  await ensureInbox();
  const watches=await sql`SELECT o.connection_id::text id,o.registration,o.hex,o.watching,o.report,o.checked_at::text checked
    FROM online_aircraft o LEFT JOIN aircraft a ON a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration
    WHERE o.user_id=${userId} AND (o.aircraft_id IS NULL OR a.active=1) ORDER BY o.registration` as {id:string;registration:string;hex:string;watching:boolean;report:string;checked:string|null}[];
  const days=await sql`SELECT d.id::text,d.day::text,d.revision,d.sections,d.reviewed,o.registration,d.report FROM online_days d
    JOIN online_aircraft o ON o.connection_id=d.connection_id AND o.user_id=d.user_id
    LEFT JOIN aircraft a ON a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration
    WHERE d.user_id=${userId} AND d.expires_at>now() AND (o.aircraft_id IS NULL OR a.active=1) AND (jsonb_array_length(d.sections)>0 OR d.id::text=${result})
    ORDER BY (d.id::text=${result}) DESC,d.day DESC,d.id DESC LIMIT 100` as Day[];
  return {watches,days};
}

export async function getReview(userId:number,id:string,revision:number,index:number){
  if(!/^[1-9]\d{0,17}$/.test(id)||!Number.isSafeInteger(revision)||!Number.isSafeInteger(index)||index<0)return null;
  await ensureInbox();
  const [day]=await sql`SELECT d.id::text,d.day::text,d.revision,d.sections,d.reviewed,d.points,o.registration
    FROM online_days d JOIN online_aircraft o ON o.connection_id=d.connection_id AND d.user_id=o.user_id
    LEFT JOIN aircraft a ON a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration
    WHERE d.user_id=${userId} AND d.id=${id} AND d.expires_at>now() AND (o.aircraft_id IS NULL OR a.active=1)` as (Day&{points:Fix[]})[];
  const part=day?.sections[index];
  if(!part||day.revision!==revision||day.reviewed.some(r=>overlaps(r,part)))return null;
  const points=day.points.filter(p=>p.ms>=part.start&&p.ms<=part.end);
  const source=part.sources.join(" + ");
  const track:InboxTrack={id,revision,index,registration:day.registration,
    name:"Online "+day.registration+" "+day.day+" "+source+".csv",text:csv(points),source};
  return {track,part,points};
}

// The row count guard aborts the same transaction that writes the reviewed flight.
export function consumeSection(userId:number,track:InboxTrack,part:Section,state:Review["state"]){
  const review:Review={start:part.start,end:part.end,state};
  return sql`WITH claimed AS (UPDATE online_days SET revision=revision+1,reviewed=reviewed||${JSON.stringify([review])}::jsonb
    WHERE id=${track.id} AND user_id=${userId} AND revision=${track.revision} AND expires_at>now()
    RETURNING id) SELECT CASE WHEN ${state}::text='added' THEN 1/count(*)::integer ELSE count(*)::integer END AS ok FROM claimed`;
}

export async function loadWatches(queueDay?:string){
  await ensureInbox();
  if(queueDay)await sql`INSERT INTO online_days(user_id,connection_id,day)
    SELECT o.user_id,o.connection_id,${queueDay}::date FROM online_aircraft o
    LEFT JOIN aircraft a ON a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration
    WHERE o.watching AND a.active=1 ON CONFLICT(connection_id,day) DO NOTHING`;
  const rows=await sql`SELECT o.user_id uid,o.connection_id aid,o.registration,o.hex FROM online_aircraft o
    LEFT JOIN aircraft a ON a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration
    WHERE o.watching AND a.active=1 ORDER BY o.checked_at NULLS FIRST,o.connection_id`;
  return rows.map(r=>({userId:Number(r.uid),connectionId:Number(r.aid),registration:String(r.registration),hex:String(r.hex)}));
}

function nearby(p:Fix){
  const pos={lat:p.lat,lon:p.lon,alt:null,time:null};
  const dist=(q:{lat:number;lon:number})=>haversineKm(pos,{lat:q.lat,lon:q.lon,alt:null,time:null});
  return catalogAirfieldsNear([pos],2.5).sort((a,b)=>dist(a)-dist(b))[0]?.ident??"";
}

export async function storePoints(w:Watch,day:string,incoming:Fix[],archive=false){
  const {userId,connectionId}=w;
  const start=dayStart(day);
  if(!Number.isFinite(start))throw Error("Invalid day");
  const valid=incoming.filter(p=>p.ms>=start&&p.ms<start+dayMs);
  // Optimistic concurrency also protects reviews open in a different tab.
  for(let attempt=0;attempt<3;attempt++){
    const [existing]=await sql`SELECT revision,points FROM online_days WHERE user_id=${userId} AND connection_id=${connectionId} AND day=${day}` as {revision:number;points:Fix[]}[];
    const {points,conflicts}=mergeFixes([existing?.points??[],valid]);
    const sections:Section[]=flights(points).map(part=>({
      preview:preview(part,nearby(part[0]),nearby(part.at(-1)!)),start:part[0].ms,end:part.at(-1)!.ms,count:part.length,sources:sources(part),
      gaps:part.filter((p,i)=>i>0&&p.ms-part[i-1].ms>60000).length
    }));
    const rows=await sql`INSERT INTO online_days(user_id,connection_id,day,points,sections,archived)
      SELECT o.user_id,o.connection_id,${day}::date,${JSON.stringify(points)}::jsonb,${JSON.stringify(sections)}::jsonb,${archive}
      FROM online_aircraft o LEFT JOIN aircraft a ON a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration
      WHERE o.user_id=${userId} AND o.connection_id=${connectionId} AND o.hex=${w.hex} AND o.registration=${w.registration} AND (o.aircraft_id IS NULL OR a.active=1)
      ON CONFLICT(connection_id,day) DO UPDATE SET points=excluded.points,sections=excluded.sections,
        archived=online_days.archived OR excluded.archived,
        revision=online_days.revision+CASE WHEN online_days.points=excluded.points THEN 0 ELSE 1 END
      WHERE online_days.user_id=${userId} AND online_days.revision=${existing?.revision??0}
      RETURNING id`;
    if(rows.length)return {id:String(rows[0].id),sections:sections.length,conflicts};
  }
  throw Error("Aircraft or inbox changed during sync");
}

async function cooldown(scope:string,seconds:number){
  const rows=await sql`INSERT INTO online_cooldown(scope,until_at) VALUES(${scope},now()+${seconds}*interval '1 second')
    ON CONFLICT(scope) DO UPDATE SET until_at=excluded.until_at WHERE online_cooldown.until_at<=now() RETURNING scope`;
  return rows.length>0;
}

const guarded:RequestJson=async(url,options)=>{
  if(new URL(url).hostname!=="api.adsb.lol")return fetchJson(url,options);
  if(!await cooldown("adsb.lol",7)){
    const [pause]=await sql`SELECT ceil(extract(epoch FROM until_at-now())) seconds FROM online_cooldown WHERE scope='adsb.lol'`;
    const delay=Math.max(1,Number(pause?.seconds)||1);
    if(delay>7)throw Error("limited:"+delay);
    await wait(delay*1000);
    if(!await cooldown("adsb.lol",7))throw Error("limited:7");
  }
  try{return await fetchJson(url,options)}
  catch(e){
    if(e instanceof Error&&/^limited:\d+$/.test(e.message)){
      const delay=Number(e.message.slice(8));
      await sql`UPDATE online_cooldown SET until_at=greatest(until_at,now()+${delay}*interval '1 second') WHERE scope='adsb.lol'`;
    }
    throw e;
  }
};
export async function requestSync(userId:number,registration:string,hex:string,day:string,watching:boolean,other=false,get:RequestJson=guarded){
  await ensureInbox();
  registration=storedRegistration(registration);
  const key=registrationKey(registration);
  if(!/^[A-Z0-9]{2,12}$/.test(key)||registration.length>18||!Number.isFinite(dayStart(day))||
    dayStart(day)>Date.now()||dayStart(day)<Date.now()-365*dayMs||hex&&!hexCode(hex))
    return "Enter a valid registration, date and optional six-digit ICAO address.";
  const plane=await findListedAircraft(userId,registration);
  if(plane&&Number(plane.active)!==1)return "This aircraft is inactive. Reactivate it in your library first.";
  if(!plane&&!other)return "Choose a saved aircraft or select Other aircraft.";
  registration=plane?.registration??registration;
  if(!await cooldown("pilot:"+userId,8))return "Please wait a few seconds before searching again.";
  const [saved]=await sql`SELECT hex,registration FROM online_aircraft WHERE user_id=${userId} AND registration_key=${key}`;
  if(saved&&hex&&saved.hex&&saved.hex!==hex)return "Disconnect the old aircraft address before changing it.";
  let address=hex||String(saved?.hex??"");
  if(!address){
    try{address=await resolveHex(registration,process.env,get)}
    catch{if(!process.env.FR24_API_TOKEN&&!process.env.FLIGHTAWARE_API_KEY)return "Address lookup is unavailable. Enter the six-digit ICAO address or try again later."}
  }
  if(!address&&!process.env.FR24_API_TOKEN&&!process.env.FLIGHTAWARE_API_KEY)return "No unique ICAO address found for "+registration+". Check the registration or enter the six-digit Mode S code from the aircraft transponder.";
  const [link]=await sql`INSERT INTO online_aircraft(user_id,aircraft_id,registration_key,registration,hex,watching)
    SELECT u.id,a.id,${key},${registration},${address},(${watching} AND a.id IS NOT NULL)
    FROM users u LEFT JOIN aircraft a ON a.user_id=u.id AND a.registration=${registration} AND a.active=1
    WHERE u.id=${userId} AND u.email NOT LIKE 'deleted-%@flytally.invalid'
    ON CONFLICT(user_id,registration_key) DO UPDATE SET watching=online_aircraft.watching OR excluded.watching,
      aircraft_id=excluded.aircraft_id,registration=excluded.registration,hex=excluded.hex
    WHERE (online_aircraft.hex='' OR online_aircraft.hex=excluded.hex)
    RETURNING connection_id`;
  if(!link)return "Aircraft details changed. Please search again.";
  const connectionId=Number(link.connection_id);
  await sql`DELETE FROM online_days WHERE user_id=${userId} AND connection_id=${connectionId} AND expires_at<=now()`;
  return sync({userId,connectionId,registration,hex:address},day,get);
}

export async function sync(w:Watch,day:string,get:RequestJson=guarded){
  const target:Target={registration:w.registration,hex:w.hex,day};
  const reports:Report[]=await collect(target,process.env,get);
  const {id,sections,conflicts}=await storePoints(w,day,reports.flatMap(r=>r.points));
  const result=reports.map(r=>r.source+" "+(r.status==="ok"?r.points.length+" points":r.status.startsWith("limited:")?"retry in "+r.status.slice(8)+" s":r.status)).join(" · ");
  const report=day+" · "+result+" · "+sections+" flight suggestions"+(conflicts?" · "+conflicts+" conflicting samples":"");
  await sql`UPDATE online_aircraft SET checked_at=now(),report=${report} WHERE user_id=${w.userId} AND connection_id=${w.connectionId} AND hex=${w.hex}`;
  await sql`UPDATE online_days SET report=${report} WHERE id=${id} AND user_id=${w.userId}`;
  return {id,report};
}
export async function cleanup(){
  await ensureInbox();
  await sql`DELETE FROM online_days WHERE expires_at<=now()`;
  await sql`DELETE FROM online_cooldown WHERE until_at<=now()`;
  await sql`DELETE FROM online_aircraft o WHERE o.aircraft_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM aircraft a WHERE a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration AND a.active=1)
    OR (NOT o.watching AND NOT EXISTS(SELECT 1 FROM online_days d WHERE d.connection_id=o.connection_id)
      AND o.checked_at<now()-interval '14 days')`;
}
