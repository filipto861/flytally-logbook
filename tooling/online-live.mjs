// Run as a separate Node 24 process. Persist only tracks of watched aircraft.
import { createConnection } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { useServerModules } from "./server-module-hooks.mjs";
import { snapshot, sbs, ogn, matches } from "../lib/online/live.ts";
import { fetchJson } from "../lib/online/providers.ts";
useServerModules();
const {loadWatches,storePoints}=await import("../lib/online/store.ts");
const env=process.env;
const flarm=JSON.parse(env.OGN_FLARM_MAP||"{}");
const interval=Math.max(15,Number(env.ONLINE_POLL_SECONDS)||30)*1000;
const feeds=[];
if(env.ADSBFI_ENABLED==="1")feeds.push(["adsb.fi","https://opendata.adsb.fi/api/v2/icao/{hex}"]);
if(env.AIRPLANES_API_KEY)feeds.push(["Airplanes.live","https://api.airplanes.live/v2/hex/{hex}",env.AIRPLANES_API_KEY]);
if(env.SAFESKY_API_KEY)feeds.push(["SafeSky","https://public-api.safesky.app/v1/beacons/{hex}",env.SAFESKY_API_KEY]);
if(env.READSB_URL)feeds.push(["readsb",env.READSB_URL]);
if(env.THEAIRTRAFFIC_URL&&env.THEAIRTRAFFIC_KEY)feeds.push(["TheAirTraffic",env.THEAIRTRAFFIC_URL,env.THEAIRTRAFFIC_KEY]);
if(!feeds.length&&!env.OGN_USER&&env.ADSBHUB_ENABLED!=="1")throw Error("Enable at least one live source");
let watches=await loadWatches();
const batches=new Map(),paused=new Map();
function accept(items){
  for(const item of items){
    if(Math.abs(item.point.ms-Date.now())>120000)continue;
    for(const w of watches){
      if(!matches(w,item))continue;
      const day=new Date(item.point.ms).toISOString().slice(0,10);
      const key=[w.connectionId,w.hex,day].join("/");
      if(!batches.has(key))batches.set(key,{w,day,points:[]});
      const {points}=batches.get(key);
      if(points.length<10000)points.push(item.point);
    }
  }
}
function connect(host,port,decode,login){
  const socket=createConnection({host,port});
  let pending="";
  socket.setTimeout(180000,()=>socket.destroy());
  socket.setEncoding("utf8");
  socket.on("connect",()=>{if(login)socket.write(login+"\r\n")});
  socket.on("data",data=>{
    const lines=(pending+data).split("\n");
    pending=lines.pop();
    if(pending.length>8192)pending="";
    for(const line of lines)if(line.length<=8192)accept(decode(line));
  });
  socket.on("error",()=>console.warn(host,"connection lost"));
  socket.on("close",()=>setTimeout(()=>connect(host,port,decode,login),30000));
}
const once=process.argv.includes("--once");
if(!once&&env.ADSBHUB_ENABLED==="1")connect("data.adsbhub.org",5002,sbs);
if(!once&&env.OGN_USER){
  if(!/^[a-z0-9-]{1,10}$/i.test(env.OGN_USER)||!/^[\d./ -]+$/.test(env.OGN_REGION??""))throw Error("Set OGN_USER and OGN_REGION (latitude/longitude/radiusKm)");
  connect("aprs.glidernet.org",14580,line=>ogn(line,Date.now(),flarm),"user "+env.OGN_USER+" pass -1 vers FlyTally 1.0 filter r/"+env.OGN_REGION);
}
async function poll([source,template,key]){
  const addresses=[...new Set(watches.map(w=>w.hex).filter(Boolean))];
  if(!addresses.length)return;
  for(const hex of template.includes("{hex}")?addresses:[""]){
    if(paused.get(source)>Date.now())break;
    const url=template.replace("{hex}",source==="SafeSky"?hex.toUpperCase():hex);
    if(key&&!url.startsWith("https://"))throw Error("Keyed sources require HTTPS");
    try{
      const payload=await fetchJson(url,{headers:key?{"x-api-key":key}:{}});
      accept(snapshot(source,payload));
    }catch(error){
      if(error.message!=="http:404"){
        const delay=error.message.startsWith("limited:")?Number(error.message.slice(8))*1000:60000;
        paused.set(source,Date.now()+delay);
        console.warn(source,"temporarily unavailable");
      }
    }
    await wait(1100);
  }
}
do{
  const started=Date.now();
  watches=await loadWatches();
  await Promise.all(feeds.map(poll));
  for(const [key,batch] of batches){
    batches.delete(key);
    if(!watches.some(w=>w.connectionId===batch.w.connectionId&&w.hex===batch.w.hex))continue;
    try{await storePoints(batch.w,batch.day,batch.points)}
    catch{console.warn("Could not persist a batch of live positions")}
  }
  if(once)break;
  await wait(Math.max(1000,interval-(Date.now()-started)));
}while(true);
