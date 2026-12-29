import { dayMs, fix, hexCode, sameReg, type Fix, type Source } from "./track.ts";

export type FeedPoint={hex:string;point:Fix;registration?:string};
type Beacon={id?:string;transponder_type?:string;last_update?:number;latitude?:number;longitude?:number;altitude?:number;status?:string};
type Aircraft={hex?:string;r?:string;seen_pos?:number;lat?:number;lon?:number;alt_baro?:number|"ground";type?:string};
type Snapshot={now?:number;aircraft?:Aircraft[];ac?:Aircraft[]};
export function snapshot(source:Source,payload:unknown):FeedPoint[]{
  if(source==="SafeSky"){
    const b=payload as Beacon;
    const hex=hexCode(b?.id);
    if(!hex||!["ADS-B","MODE-S"].includes(b.transponder_type??"")||!b.last_update)return [];
    return fix(source,b.last_update*1000,b.latitude,b.longitude,b.status==="GROUNDED"?"ground":typeof b.altitude==="number"?b.altitude/0.3048:null,b.transponder_type).map(point=>({hex,point}));
  }
  const data=payload as Snapshot;
  if(!data?.now||!Number.isFinite(data.now))return [];
  const now=data.now<1e11?data.now*1000:data.now;
  const items=data.ac??data.aircraft;
  if(!Array.isArray(items))return [];
  return items.flatMap(a=>{
    const hex=hexCode(a?.hex);
    if(!hex||typeof a.seen_pos!=="number"||a.seen_pos<0||a.seen_pos>30)return [];
    return fix(source,now-a.seen_pos*1000,a.lat,a.lon,a.alt_baro,a.type).map(point=>({hex,point,registration:a.r}));
  });
}
export function matches(w:{hex:string;registration:string},p:FeedPoint){
  return p.hex===w.hex&&(!p.registration||sameReg(p.registration,w.registration));
}

// SBS BaseStation MSG,3 is airborne position. MSG,2 is surface position.
export function sbs(line:string):FeedPoint[]{
  const c=line.trim().split(","),hex=hexCode(c[4]);
  if(!hex||c[0]!=="MSG"||!["2","3"].includes(c[1])||!c[14]?.trim()||!c[15]?.trim())return [];
  const ms=Date.parse(c[6].replaceAll("/","-")+"T"+c[7]+"Z");
  return fix("ADSBHub",ms,Number(c[14]),Number(c[15]),c[1]==="2"?"ground":c[11]?Number(c[11]):null,"adsb").map(point=>({hex,point}));
}

// Accept only ICAO-addressed aircraft, or a separately configured FLARM-to-ICAO link.
export function ogn(line:string,now:number,flarm:Record<string,string>={}):FeedPoint[]{
  const id=/\bid([0-9a-f]{2})([0-9a-f]{6})\b/i.exec(line);
  if(!id)return [];
  const flags=Number.parseInt(id[1],16),address=hexCode(id[2]);
  if(flags&0xc0||!address)return [];
  const hex=(flags&3)===1?address:(flags&3)===2?hexCode(flarm[address]):"";
  const m=/:\/(\d\d)(\d\d)(\d\d)h(\d\d)(\d\d\.\d\d)([NS]).(\d{3})(\d\d\.\d\d)([EW]).*?\/A=(\d{6})/.exec(line);
  if(!hex||!m||+m[1]>23||+m[2]>59||+m[3]>59||+m[5]>=60||+m[8]>=60)return [];
  let ms=Math.floor(now/dayMs)*dayMs+(+m[1]*3600+ +m[2]*60+ +m[3])*1000;
  if(ms>now+dayMs/2)ms-=dayMs;
  if(ms<now-dayMs/2)ms+=dayMs;
  if(Math.abs(ms-now)>120000)return [];
  const lat=(+m[4]+ +m[5]/60)*(m[6]==="N"?1:-1),lon=(+m[7]+ +m[8]/60)*(m[9]==="E"?1:-1);
  return fix("OGN",ms,lat,lon,+m[10]).map(point=>({hex,point}));
}
