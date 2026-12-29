import { gunzipSync } from "node:zlib";

// A split TAR is one byte stream. A header or a compressed trace may cross parts.
// Read at most one wanted file at a time and never extract paths to the filesystem.
export async function* archiveRecords(chunks:AsyncIterable<Uint8Array>,wanted:Set<string>){
  let remaining=0,padding=0,header=Buffer.alloc(512),used=0,hex="";
  let file:Buffer|undefined;
  for await(const chunk of chunks){
    let pos=0;
    while(pos<chunk.length){
      if(remaining){
        const n=Math.min(remaining,chunk.length-pos);
        if(file)file.set(chunk.subarray(pos,pos+n),file.length-remaining);
        pos+=n;remaining-=n;
        if(!remaining&&file){
          const value:unknown=JSON.parse(gunzipSync(file,{maxOutputLength:12*1024*1024}).toString("utf8"));
          file=undefined;
          yield {hex,value};
        }
        continue;
      }
      if(padding){
        const n=Math.min(padding,chunk.length-pos);
        padding-=n;pos+=n;continue;
      }
      const n=Math.min(512-used,chunk.length-pos);
      header.set(chunk.subarray(pos,pos+n),used);
      used+=n;pos+=n;
      if(used<512)continue;
      used=0;
      if(header.every(b=>b===0))return;
      const field=(i:number,l:number)=>header.toString("ascii",i,i+l).split("\0")[0].trim();
      const sum=Number.parseInt(field(148,8),8);
      header.fill(32,148,156);
      if(sum!==header.reduce((a,b)=>a+b,0)||!/^[0-7]+$/.test(field(124,12)))throw Error("Invalid TAR header");
      remaining=Number.parseInt(field(124,12),8);
      padding=(512-remaining%512)%512;
      const match=/^(?:\.\/)?traces\/[a-f0-9]{2}\/trace_full_([a-f0-9]{6})\.json$/i.exec(field(0,100));
      hex=match?.[1].toLowerCase()??"";
      if(wanted.has(hex)&&remaining>0&&remaining<=8*1024*1024&&[0,48].includes(header[156]))file=Buffer.alloc(remaining);
    }
  }
  throw Error("Truncated daily archive");
}

export function archiveParts(day:string,manifest:string){
  const date=day.replaceAll("-",".");
  const prefix="https://github.com/adsblol/globe_history_"+day.slice(0,4)+"/releases/download/v"+date+"-planes-readsb-";
  const line=manifest.split(/\r?\n/).find(l=>l.startsWith(prefix));
  if(!line)return [];
  const parts=line.trim().split(",");
  if(parts.length>6||!parts.every((url,i)=>{
    const instance=/^(prod|staging)-\d+$/.exec(url.slice(prefix.length).split("/")[0]);
    if(!instance)return false;
    const tag=prefix+instance[0];
    const tar=tag+"/"+tag.slice(tag.lastIndexOf("/")+1)+".tar";
    return url===tar+".a"+String.fromCharCode(97+i)||(parts.length===1&&url===tar);
  }))throw Error("Missing or unexpected archive parts");
  return parts;
}
