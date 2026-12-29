import { test } from "node:test";
import { preview } from "../lib/online/preview.ts";

test("preview preserves peak, gaps, endpoints and date-line continuity",()=>{
  const points=Array.from({length:1000},(_,i)=>({
    lat:50,lon:i<500?179.95+i/10000:-180+(i-500)/10000,
    alt:i===433?3048:305,ms:i*1000+(i>710?70000:0),source:"adsb.lol" as const,
    ground:i===0,kind:"adsb" as const,stale:false,geometric:false
  }));
  const {samples,peak}=preview(points);
  assert.equal(peak,10000);
  assert.equal(samples[0][3],null);
  assert.equal(samples.at(-1)?.[0],1069);
  assert.ok(samples.length<=164&&samples.some(p=>p[3]===10000));
  assert.equal(samples.filter(p=>p[4]).length,1);
  assert.ok(samples.every((p,i)=>!i||p[1]>=samples[i-1][1]));
});
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { directoryIndex } from "../lib/online/aircraft-directory.ts";
import { registrationKey } from "../lib/aircraft-registration.ts";
import { collect,resolveHex } from "../lib/online/providers.ts";
import { csv,dayStart,fix,flights,mergeFixes,readTrace } from "../lib/online/track.ts";
import { parseTrackFile } from "../lib/track-processing.ts";
import { matches,ogn,sbs,snapshot } from "../lib/online/live.ts";
import { archiveParts,archiveRecords } from "../lib/online/archive.ts";

const day=new Date().toISOString().slice(0,10),target={day,hex:"abcdef",registration:"OK-XYZ"};
const t=dayStart(day);
const trace={timestamp:t/1000,icao:"ABCDEF",r:"OKXYZ",trace:[
  [0,50,14,"ground",0,0,0],[1.25,50.001,14,1000,110,30,1,null,null,"mlat"],
  [8,50.005,14,null,110,30,0,null,null,"adsb_icao",1100],
  [9,NaN,14,1000],[10,51,null,1000]
]};
test("readsb timestamps, altitude, identity and the CSV bridge",()=>{
  // Fixed fixture avoids testing against a live clock at midnight.
  const data={...trace,timestamp:1700000000};
  const points=readTrace(data,target,"adsb.lol");
  assert.equal(points.length,3);
  assert.equal(points[1].ms,1700000001250);
  assert.equal(points[1].stale,true);
  assert.equal(points[2].geometric,true);
  assert.deepEqual(parseTrackFile(csv(points),"test.csv").map(p=>p.alt),[0,304.8,335.28]);
  assert.throws(()=>readTrace({...data,r:"OK-XZZ"},target,"adsb.lol"),/identity/);
  assert.throws(()=>readTrace({...data,icao:"~abcdef"},target,"adsb.lol"),/identity/);
  assert.equal(Number.isNaN(dayStart("2026-02-31")),true);
});
test("fusion uses a real fix, rejects a jump, fills gaps, and is replayable",()=>{
  const base=1700000000000;
  const a=[0,10,20,40].flatMap(s=>fix("adsb.lol",base+s*1000,50+s/2000,14,1200,"mlat"));
  const b=[10,15,30].flatMap(s=>fix("FR24",base+s*1000,s===15?51:50+s/2000,14,1230,"adsb"));
  const {points,conflicts}=mergeFixes([a,b]);
  assert.equal(conflicts,1);
  assert.deepEqual(points.map(p=>p.source),["adsb.lol","FR24","adsb.lol","FR24","adsb.lol"]);
  assert.deepEqual(mergeFixes([points,b,a]).points,points);
  assert.equal(flights(points).length,1);
  assert.equal(flights(points.map(p=>({...p,ground:true}))).length,0);
});
test("all historical adapters isolate failures and reject other aircraft and projected positions",async()=>{
  const env={FR24_API_TOKEN:"token",FLIGHTAWARE_API_KEY:"key",ADSBX_API_KEY:"key",OPENSKY_CLIENT_ID:"id",OPENSKY_CLIENT_SECRET:"secret"};
  const reports=await collect(target,env,async(url,options)=>{
    if(url.includes("adsb.lol"))throw Error("limited:37");
    if(url.includes("adsbexchange"))return trace;
    if(url.includes("flight-summary")){
      assert.equal(new URL(url).searchParams.get("registrations"),target.registration);
      return {data:[{reg:"OKXYZ",fr24_id:"abcd"},{reg:"OKXXX",fr24_id:"bbbb"}]};
    }
    if(url.includes("flight-tracks")){
      assert.equal(new URL(url).searchParams.get("flight_id"),"abcd");
      return [{fr24_id:"abcd",tracks:[{lat:50,lon:14,timestamp:day+"T00:00:00",alt:1000,source:"ADS-B"}]}];
    }
    if(url.includes("auth.opensky")){assert.equal(options?.method,"POST");return {access_token:"test"}}
    if(url.includes("flights/aircraft"))return [];
    if(url.includes("tracks/all"))return {icao24:target.hex,path:[[t/1000,50,14,900,0,false]]};
    if(url.includes("flightaware")&&url.endsWith("/track"))return {positions:["A","P"].map(update_type=>({timestamp:day+"T00:00:00Z",latitude:50,longitude:14,altitude:10,update_type}))};
    if(url.includes("flightaware"))return {flights:[{registration:"OK-XYZ",fa_flight_id:"demo",actual_off:"00:00"}]};
    throw Error("unexpected request");
  });
  assert.equal(reports[0].status,"limited:37");
  assert.deepEqual(reports.slice(1).map(r=>[r.source,r.points.length]),[["ADSBexchange",3],["FR24",1],["OpenSky",1],["FlightAware",1]]);
  assert.equal(reports.at(-1)?.points[0].alt,304.8);
  assert.equal(await resolveHex("OKXYZ",{},async()=>({response:{aircraft:{registration:"OK-XYZ",mode_s:"ABCDEF"}}})),"abcdef");
});
test("directory resolves a parked OK-BID on adsbdb 404, ignores separators and rejects ambiguity",async()=>{
  const index=await directoryIndex(gzipSync([
    "49D5D4;OK-BID;BR23;00;BRM AERO Bristell B23;;;",
    "49D5D4;OKBID;BR23;00;;;;",
    "FFFFFF;OK-ERR;;;;;;",
    "489999;OK-DUP;;;;;;","480000;OKDUP;;;;;;","480000;OK-DUP;;;;;;"
  ].join("\r\n")));
  assert.equal(index.has("OKERR"),false);
  let liveCalls=0;
  const get=async(url:string)=>{
    if(url.includes("adsbdb"))throw Error("http:404");
    liveCalls++;
    return {ac:[]};
  };
  const lookup=async(reg:string)=>index.get(registrationKey(reg))??"";
  for(const reg of ["OK-BID","okbid","OK BID","OK‑BID"]){
    assert.equal(await resolveHex(reg,{},get,lookup),"49d5d4");
  }
  assert.equal(liveCalls,0);
  assert.equal(await resolveHex("OK-DUP",{},get,lookup),"");
  assert.equal(liveCalls,1);
});
test("a directory outage still permits a unique live match",async()=>{
  const failure=async()=>{throw Error("offline")};
  const get=async(url:string)=>url.includes("adsbdb")?{}:{ac:[{r:"OK-BID",hex:"49d5d4"}]};
  assert.equal(await resolveHex("OKBID",{},get,failure),"49d5d4");
  await assert.rejects(resolveHex("OK-XYZ",{},get,failure),/unavailable/);
  await assert.rejects(directoryIndex(gzipSync("broken database")),/Invalid/);
});
test("live receivers keep clock and identity and ignore stale or private beacons",()=>{
  const now=Date.parse("2025-01-02T00:00:10Z");
  const beacon={id:"ABCDEF",latitude:50,longitude:14,last_update:now/1000,altitude:1000};
  assert.equal(snapshot("SafeSky",{...beacon,transponder_type:"ADVISORY"}).length,0);
  assert.equal(snapshot("SafeSky",{...beacon,transponder_type:"ADS-B"})[0].point.alt,1000);
  const a={hex:"ABCDEF",r:"OKXYZ",lat:50,lon:14,seen_pos:2,alt_baro:1200,type:"adsb_icao"};
  for(const name of ["readsb","adsb.fi","Airplanes.live","TheAirTraffic"] as const){
    const sample=snapshot(name,{now,ac:[a,{...a,seen_pos:71}]});
    assert.equal(sample.length,1);
    assert.equal(sample[0].point.ms,now-2000);
    assert.ok(matches(target,sample[0]));
    assert.ok(!matches(target,{...sample[0],registration:"OK-XXX"}));
  }
  assert.equal(sbs("MSG,3,1,1,ABCDEF,1,2025/01/02,00:00:10.000,,,TEST,4000,100,10,50,14")[0].point.ms,now);
  const line="ICAABCDEF>APRS,qAS,EGHL:/235958h5111.32N/00102.04W'086/007/A=000607 id0DABCDEF";
  assert.equal(ogn(line,now)[0].point.ms,now-12000);
  assert.equal(ogn(line.replace("id0D","id4D"),now).length,0);
  assert.equal(ogn(line.replace("id0D","id0A"),now).length,0);
});
test("streamed gzip trace crossing TAR parts, restricted manifest and truncation",async()=>{
  const tag="v2026.01.01-planes-readsb-prod-0";
  const url=`https://github.com/adsblol/globe_history_2026/releases/download/${tag}/${tag}.tar.a`;
  assert.equal(archiveParts("2026-01-01",url+"a,"+url+"b").length,2);
  assert.throws(()=>archiveParts("2026-01-01",url+"a,https://invalid.example/path"));
  const bytes=gzipSync(JSON.stringify({icao:"abcdef"})),header=Buffer.alloc(512);
  header.write("./traces/ef/trace_full_abcdef.json");
  header.write(bytes.length.toString(8).padStart(11,"0"),124);
  header.fill(32,148,156);
  header.write(header.reduce((s,n)=>s+n,0).toString(8).padStart(6,"0")+"\0 ",148);
  async function* chunks(valid:boolean){
    yield header.subarray(0,53);yield header.subarray(53);yield bytes.subarray(0,2);
    if(valid){yield bytes.subarray(2);yield Buffer.alloc(1024-bytes.length)}
  }
  const parse=async(valid:boolean)=>{
    const records=[];
    for await(const entry of archiveRecords(chunks(valid),new Set(["abcdef"])))records.push(entry);
    return records;
  };
  assert.deepEqual(await parse(true),[{hex:"abcdef",value:{icao:"abcdef"}}]);
  await assert.rejects(parse(false),/Truncated/);
});
