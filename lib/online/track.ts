import { registrationKey } from "../aircraft-registration.ts";
import { hasAirborneMovement, haversineKm, isImplausiblePositionTransition, suggestedSplits, splitPoints, type KmlPoint } from "../track-processing.ts";

export type Source = "adsb.lol" | "ADSBexchange" | "FR24" | "OpenSky" | "FlightAware" | "ADSBHub" | "OGN" | "adsb.fi" | "Airplanes.live" | "TheAirTraffic" | "readsb" | "SafeSky";
export type Target = { registration:string; hex:string; day:string };
export type Fix = {
  ms:number; lat:number; lon:number; alt:number|null; ground:boolean;
  source:Source; kind:"adsb"|"mlat"|"other"; stale:boolean; geometric:boolean;
};
export const hexCode = (value:unknown) => typeof value==="string" && /^[a-f0-9]{6}$/i.test(value) && !/^(000000|ffffff)$/i.test(value) ? value.toLowerCase() : "";
export const sameReg = (a:unknown,b:unknown) => Boolean(registrationKey(a)) && registrationKey(a)===registrationKey(b);
export const dayMs = 86400000;
export function dayStart(day:string){
  const ms=Date.parse(day+"T00:00:00Z");
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===day ? ms : NaN;
}
export function timeMs(x:unknown){
  if(typeof x==="number") return x*1000;
  if(typeof x!=="string"||!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d/.test(x))return NaN;
  return Date.parse(x.replace(" ","T")+(/(Z|[+-]\d\d:?\d\d)$/i.test(x)?"":"Z"));
}
export function fix(source:Source,ms:number,lat:unknown,lon:unknown,feet:unknown,mode:unknown="",flags=0):Fix[] {
  if(!Number.isFinite(ms)||ms<946684800000||ms>Date.now()+60000||
    typeof lat!=="number"||typeof lon!=="number"||!Number.isFinite(lat)||!Number.isFinite(lon)||
    Math.abs(lat)>90||Math.abs(lon)>180||(!lat&&!lon)) return [];
  const kind=String(mode).toLowerCase();
  if(/projected|estimated|dead.reckoning/.test(kind))return [];
  const alt=typeof feet==="number"&&feet>=-2000&&feet<=100000?Math.round(feet*0.3048*100)/100:null;
  return [{ms:Math.round(ms),lat,lon,alt,source,kind:kind.includes("mlat")?"mlat":/^ads[-_]?b/.test(kind)?"adsb":"other",
    ground:feet==="ground",stale:Boolean(flags&1),geometric:Boolean(flags&8)}];
}
export function readTrace(payload:unknown,target:Target,source:Source):Fix[]{
  const data=payload as {icao?:string;r?:string;timestamp:number;trace:unknown[][]};
  if(!data||!target.hex||hexCode(data.icao)!==target.hex||data.r&&!sameReg(data.r,target.registration))throw Error("identity");
  if(!Number.isFinite(data.timestamp)||!Array.isArray(data.trace))throw Error("format");
  return data.trace.flatMap(p=>{
    if(!Array.isArray(p)||typeof p[0]!=="number")return [];
    const geometric=p[3]==null&&typeof p[10]==="number";
    return fix(source,(data.timestamp+p[0])*1000,p[1],p[2],geometric?p[10]:p[3],p[9],(Number(p[6])||0)|(geometric?8:0));
  });
}
export function gps(p:Fix):KmlPoint{
  return {lat:p.lat,lon:p.lon,alt:p.ground?0:p.alt,time:new Date(p.ms).toISOString()};
}
export function csv(points:Fix[]){
  return ["time,lat,lon,alt_m",...points.map(p=>[new Date(p.ms).toISOString(),p.lat,p.lon,p.ground?0:p.alt].join(","))].join("\n");
}
function rank(p:Fix){
  return (p.stale?-10:0)+(p.kind==="adsb"?6:p.kind==="mlat"?2:3)+(p.alt!==null||p.ground?1:0);
}
function compatible(a:Fix,b:Fix){
  const seconds=Math.abs(b.ms-a.ms)/1000;
  return haversineKm(gps(a),gps(b))<=0.25+seconds*0.39&&!isImplausiblePositionTransition(gps(a),gps(b),seconds);
}

// Pick actual observations. Never average conflicting tracks or synthesize missing points.
export function mergeFixes(inputs:Fix[][]){
  const sorted=inputs.flat().sort((a,b)=>a.ms-b.ms||rank(b)-rank(a)||a.source.localeCompare(b.source));
  const result:Fix[]=[];
  let conflicts=0;
  for(let i=0;i<sorted.length;){
    const first=sorted[i],bucket=[first];
    i++;
    while(i<sorted.length&&sorted[i].ms-first.ms<1000)bucket.push(sorted[i++]);
    const prev=result.at(-1),next=sorted[i];
    const ordered=bucket.sort((a,b)=>rank(b)-rank(a)||a.source.localeCompare(b.source));
    const candidates=ordered.filter(p=>!prev||compatible(prev,p));
    const point=candidates.find(p=>!next||compatible(p,next))??candidates[0];
    if(!point){conflicts++;continue}
    // A bad initial position must not lock out the rest of the track.
    const after=sorted[i+1];
    if(!prev&&next&&after&&!compatible(point,next)&&!compatible(point,after)&&compatible(next,after)){
      conflicts++;continue;
    }
    if(bucket.some(p=>!compatible(point,p)))conflicts++;
    result.push(point);
  }
  return {points:result,conflicts};
}

export function flights(points:Fix[]){
  const projected=points.map(gps);
  const parts=splitPoints(projected,suggestedSplits(projected));
  let offset=0;
  return parts.flatMap(part=>{
    const section=points.slice(offset,offset+part.length);
    offset+=part.length;
    return section.length>=3&&!section.every(p=>p.ground)&&hasAirborneMovement(part)?[section]:[];
  });
}
export const sources=(points:Fix[])=>[...new Set(points.map(p=>p.source))].sort();
