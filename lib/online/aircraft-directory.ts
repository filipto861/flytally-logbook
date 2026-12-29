import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { registrationKey } from "../aircraft-registration.ts";
import { dayMs,hexCode } from "./track.ts";

const directoryUrl="https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz";
const decompress=promisify(gunzip);

// tar1090-db CSV begins with ICAO24;registration;type;... . Keep no owner or operator details.
export async function directoryIndex(compressed:Buffer){
  const csv=(await decompress(compressed,{maxOutputLength:80*1024*1024})).toString("utf8");
  const index=new Map<string,string>();
  for(const [,raw,reg] of csv.matchAll(/^([a-f0-9]{6});([A-Z0-9 -]{2,18});/gim)){
    const key=registrationKey(reg),hex=hexCode(raw);
    if(!hex||!key)continue;
    const previous=index.get(key);
    // Duplicate rows are harmless. Never select one of several different addresses.
    index.set(key,previous===undefined||previous===hex?hex:"");
  }
  if(!index.size)throw Error("Invalid aircraft directory");
  return index;
}

async function download(){
  const response=await fetch(directoryUrl,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
  if(!response.ok||!response.body)throw Error("Aircraft directory unavailable");
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let bytes=0;
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    bytes+=value.length;
    if(bytes>16*1024*1024){await reader.cancel();throw Error("Aircraft directory too large")}
    chunks.push(value);
  }
  return directoryIndex(Buffer.concat(chunks));
}

// Only download on an adsbdb miss. Concurrent requests share one load per server instance.
let cached:Promise<Map<string,string>>|undefined;
let expires=0;
export async function directoryHex(registration:string){
  if(!cached||Date.now()>=expires){
    expires=Date.now()+dayMs;
    cached=download().catch(error=>{expires=Date.now()+60000;throw error});
  }
  return (await cached).get(registrationKey(registration))??"";
}
