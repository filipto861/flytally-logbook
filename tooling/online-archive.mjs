// Run once per requested UTC date on a worker with inexpensive ingress (approximately 3 GiB/day).
import { useServerModules } from "./server-module-hooks.mjs";
import { archiveParts, archiveRecords } from "../lib/online/archive.ts";
import { dayStart,readTrace } from "../lib/online/track.ts";
useServerModules();
const {sql}=await import("../lib/db.ts");
const {ensureInbox,storePoints}=await import("../lib/online/store.ts");
let day=process.argv[2];
const today=new Date().toISOString().slice(0,10);
if(day!=="--pending"&&(!day||!Number.isFinite(dayStart(day))||day>=today))throw Error("Specify a past UTC date YYYY-MM-DD or --pending.");
await ensureInbox();
if(day==="--pending"){
  const [next]=await sql`SELECT d.day::text AS day FROM online_days d
    JOIN online_aircraft o ON o.connection_id=d.connection_id AND d.user_id=o.user_id
    LEFT JOIN aircraft a ON a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration
    WHERE NOT d.archived AND d.day<${today}::date AND d.expires_at>now() AND (o.aircraft_id IS NULL OR a.active=1) AND o.hex<>''
    ORDER BY d.day DESC LIMIT 1`;
  if(!next){console.log("No pending history.");process.exit(0)}
  day=next.day;
}
const jobs=await sql`SELECT d.user_id,d.connection_id,o.hex,o.registration FROM online_days d
  JOIN online_aircraft o ON o.connection_id=d.connection_id AND d.user_id=o.user_id
  LEFT JOIN aircraft a ON a.id=o.aircraft_id AND a.user_id=o.user_id AND a.registration=o.registration
  WHERE d.day=${day} AND NOT d.archived AND d.expires_at>now() AND (o.aircraft_id IS NULL OR a.active=1) AND o.hex<>''`;
if(!jobs.length){console.log("No pending aircraft for this day.");process.exit(0)}
const manifest=await fetch("https://raw.githubusercontent.com/adsblol/globe_history_"+day.slice(0,4)+"/main/PREFERRED_RELEASES.txt",{signal:AbortSignal.timeout(30000)});
if(!manifest.ok)throw Error("Archive manifest unavailable");
const parts=archiveParts(day,await manifest.text());
if(!parts.length)throw Error("No archive published for this date yet");
const wanted=new Set(jobs.map(j=>j.hex));
async function* chunks(){
  for(const [index,url] of parts.entries()){
    console.log("Reading archive",day,"part",index+1,"of",parts.length);
    const res=await fetch(url,{signal:AbortSignal.timeout(30*60*1000)});
    if(!res.ok||!res.body)throw Error("Download failed "+res.status);
    yield* res.body;
  }
}
let matched=0,failed=0;
for await(const {hex,value} of archiveRecords(chunks(),wanted)){
  wanted.delete(hex);
  for(const job of jobs.filter(j=>j.hex===hex)){
    const watch={userId:Number(job.user_id),connectionId:Number(job.connection_id),registration:job.registration,hex};
    try{
      const points=readTrace(value,{...watch,day},"adsb.lol");
      await storePoints(watch,day,points,true);
      matched++;
    }catch{failed++}
  }
  if(!wanted.size)break;
}
// A successful complete pass can also establish that the receiver never saw a plane.
for(const job of jobs.filter(j=>wanted.has(j.hex))){
  await sql`UPDATE online_days SET archived=true WHERE day=${day} AND user_id=${job.user_id}
    AND connection_id=${job.connection_id} AND EXISTS(SELECT 1 FROM online_aircraft
      WHERE connection_id=${job.connection_id} AND hex=${job.hex})`;
}
console.log({day,requested:jobs.length,matched,failed});
if(failed)process.exitCode=1;
