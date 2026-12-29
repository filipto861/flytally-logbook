import { dayMs, dayStart, fix, hexCode, readTrace, sameReg, timeMs, type Fix, type Source, type Target } from "./track.ts";

import { directoryHex } from "./aircraft-directory.ts";

type Row=Record<string,unknown>;
const row=(x:unknown):Row=>x&&typeof x==="object"&&!Array.isArray(x)?x as Row:{};
function rows(x:unknown){
  if(!Array.isArray(x))throw Error("format");
  return x.map(row);
}
type Env=Record<string,string|undefined>;
export type RequestJson=(url:string,options?:RequestInit)=>Promise<unknown>;

export async function fetchJson(url:string,options:RequestInit={}):Promise<unknown>{
  const response=await fetch(url,{...options,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
  if(!response.ok){
    await response.body?.cancel();
    if(response.status===429)throw Error("limited:"+Math.max(1,Number(response.headers.get("retry-after"))||60));
    throw Error("http:"+response.status);
  }
  const reader=response.body?.getReader();
  if(!reader)throw Error("format");
  let length=0;
  const chunks:Uint8Array[]=[];
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    length+=value.byteLength;
    if(length>12*1024*1024){await reader.cancel();throw Error("oversize")}
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export function enabledSources(env:Env){
  const list:Source[]=["adsb.lol"];
  if(env.ADSBX_API_KEY)list.push("ADSBexchange");
  if(env.FR24_API_TOKEN)list.push("FR24");
  if(env.OPENSKY_CLIENT_ID&&env.OPENSKY_CLIENT_SECRET)list.push("OpenSky");
  if(env.FLIGHTAWARE_API_KEY)list.push("FlightAware");
  return list;
}
const lolHeaders=(env:Env):Record<string,string>=>env.ADSB_LOL_API_KEY?{"x-api-key":env.ADSB_LOL_API_KEY}:{};

export async function resolveHex(registration:string,env:Env,get:RequestJson,lookup=directoryHex){
  const reg=encodeURIComponent(registration);
  let directoryUnavailable=false;
  try{
    const response=row(row(await get("https://api.adsbdb.com/v0/aircraft/"+reg)).response);
    const plane=row(response.aircraft);
    if(sameReg(plane.registration,registration)&&hexCode(plane.mode_s))return hexCode(plane.mode_s);
  }catch{ /* Some registrations are missing from adsbdb. */ }
  try{
    const hex=hexCode(await lookup(registration));
    if(hex)return hex;
  }catch{directoryUnavailable=true}
  const snapshot=row(await get("https://api.adsb.lol/v2/reg/"+reg,{headers:lolHeaders(env)}));
  const matches=rows(snapshot.ac).filter(p=>sameReg(p.r,registration)&&hexCode(p.hex));
  if(matches.length===1)return hexCode(matches[0].hex);
  if(!matches.length&&directoryUnavailable)throw Error("Aircraft directory unavailable");
  return "";
}

async function fr24(target:Target,token:string,get:RequestJson){
  const headers={Authorization:"Bearer "+token,"Accept-Version":"v1",Accept:"application/json"};
  const base="https://fr24api.flightradar24.com/api/";
  const query=new URLSearchParams({flight_datetime_from:target.day+"T00:00:00",flight_datetime_to:target.day+"T23:59:59",registrations:target.registration,limit:"12"});
  const data=row(await get(base+"flight-summary/light?"+query,{headers})).data;
  const result:Fix[]=[];
  for(const entry of rows(data).slice(0,12)){
    if(!sameReg(entry.reg,target.registration)||target.hex&&entry.hex&&hexCode(entry.hex)!==target.hex)continue;
    const id=String(entry.fr24_id??"");
    if(!/^[a-f0-9]{1,16}$/i.test(id))continue;
    const response=await get(base+"flight-tracks?flight_id="+id,{headers});
    for(const leg of rows(Array.isArray(response)?response:row(response).data)){
      if(leg.fr24_id!==id||!leg.tracks)continue;
      for(const p of rows(leg.tracks))result.push(...fix("FR24",timeMs(p.timestamp),p.lat,p.lon,p.alt,p.source));
    }
  }
  return result;
}

async function openSky(target:Target,env:Env,get:RequestJson){
  const body=new URLSearchParams({grant_type:"client_credentials",client_id:env.OPENSKY_CLIENT_ID!,client_secret:env.OPENSKY_CLIENT_SECRET!});
  const token=row(await get("https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token",{method:"POST",body})).access_token;
  if(typeof token!=="string"||!token)throw Error("auth");
  const headers={Authorization:"Bearer "+token};
  const base="https://opensky-network.org/api/",start=dayStart(target.day)/1000,end=Math.min(start+86399,Math.floor(Date.now()/1000));
  const times:number[]=[];
  if(end<start+86399)times.push(0);
  try{
    const legs=await get(base+"flights/aircraft?icao24="+target.hex+"&begin="+start+"&end="+end,{headers});
    for(const leg of rows(legs).slice(0,12)){
      if(hexCode(leg.icao24)!==target.hex||typeof leg.firstSeen!=="number"||typeof leg.lastSeen!=="number")continue;
      times.push(Math.floor((leg.firstSeen+leg.lastSeen)/2));
    }
  }catch(e){if(!(e instanceof Error&&e.message==="http:404"))throw e}
  const result:Fix[]=[];
  for(const t of times){
    try{
      const data=row(await get(base+"tracks/all?icao24="+target.hex+"&time="+t,{headers}));
      if(hexCode(data.icao24)!==target.hex||!Array.isArray(data.path))continue;
      for(const p of data.path)if(Array.isArray(p))result.push(...fix("OpenSky",timeMs(p[0]),p[1],p[2],p[5]===true?"ground":typeof p[3]==="number"?p[3]/0.3048:null));
    }catch(e){if(!(e instanceof Error&&e.message==="http:404"))throw e}
  }
  return result;
}

async function flightAware(target:Target,key:string,get:RequestJson){
  const headers={"x-apikey":key};
  const base="https://aeroapi.flightaware.com/aeroapi/"+(Date.now()-dayStart(target.day)>10*dayMs?"history/":"")+"flights/";
  const query=new URLSearchParams({start:target.day+"T00:00:00Z",end:target.day+"T23:59:59Z",ident_type:"registration"});
  const legs=rows(row(await get(base+encodeURIComponent(target.registration.replace(/[- ]/g,""))+"?"+query,{headers})).flights);
  const result:Fix[]=[];
  for(const leg of legs.slice(0,12)){
    if(!sameReg(leg.registration,target.registration)||typeof leg.fa_flight_id!=="string"||!leg.actual_off)continue;
    const track=row(await get(base+encodeURIComponent(leg.fa_flight_id)+"/track",{headers}));
    for(const p of rows(track.positions)){
      if(p.update_type==="P")continue;
      result.push(...fix("FlightAware",timeMs(p.timestamp),p.latitude,p.longitude,typeof p.altitude==="number"?p.altitude*100:null,p.update_type==="A"?"adsb":p.update_type==="M"?"mlat":""));
    }
  }
  return result;
}

export type Report={source:Source;points:Fix[];status:string};
export async function collect(target:Target,env:Env,get:RequestJson=fetchJson):Promise<Report[]>{
  const {day,hex}=target;
  const today=new Date().toISOString().slice(0,10);
  return Promise.all(enabledSources(env).map(async source=>{
    let points:Fix[]=[];
    try{
      if(!hex&&source!=="FR24"&&source!=="FlightAware")throw Error("identity");
      if(source==="adsb.lol"){
        if(dayStart(day)<dayStart(today)-dayMs)return {source,points,status:"archive required"};
        points=readTrace(await get("https://api.adsb.lol/1/trace/full/"+hex,{headers:lolHeaders(env)}),target,source);
      }
      if(source==="ADSBexchange"){
        const path=day===today?"traces/":"traces-hist/"+day.replaceAll("-","/")+"/traces/";
        const url="https://www.adsbexchange.com/api/aircraft/v2/"+path+hex.slice(-2)+"/trace_full_"+hex+".json";
        points=readTrace(await get(url,{headers:{"x-api-key":env.ADSBX_API_KEY!,"Accept-Encoding":"gzip"}}),target,source);
      }
      if(source==="OpenSky")points=await openSky(target,env,get);
      if(source==="FlightAware")points=await flightAware(target,env.FLIGHTAWARE_API_KEY!,get);
      if(source==="FR24")points=await fr24(target,env.FR24_API_TOKEN!,get);
      points=points.filter(p=>p.ms>=dayStart(day)&&p.ms<dayStart(day)+dayMs);
      return {source,points,status:points.length?"ok":"no data"};
    }catch(error){
      const reason=error instanceof Error?error.message:"";
      const status=reason==="http:404"?"no data":reason==="identity"?"check ICAO address":
        /^limited:\d+$/.test(reason)?reason:/^http:\d+$/.test(reason)?reason:"unavailable";
      return {source,points:[],status};
    }
  }));
}
