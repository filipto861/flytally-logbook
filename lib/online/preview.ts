import type { Fix } from "./track.ts";

export type Sample = [seconds:number,x:number,y:number,feet:number|null,gap:boolean];
export type Preview = {samples:Sample[];peak:number|null;nearStart:string;nearEnd:string};

// Project a short track onto a north-up plane, unwrap the date line and preserve aspect ratio.
// Keep extrema within each interval so a short climb or descent survives reduction.
export function preview(points:Fix[],nearStart="",nearEnd=""):Preview{
  if(!points.length)return {samples:[],peak:null,nearStart,nearEnd};
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,peak:number|null=null;
  const scale=Math.cos(points[0].lat*Math.PI/180);
  let lon=0;
  const coords=points.map((p,i)=>{
    const prev=points[i-1]??p;
    lon+=((p.lon-prev.lon+540)%360)-180;
    const x=lon*scale,y=p.lat;
    minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
    const ft=p.ground||p.alt===null?null:Math.round(p.alt/0.3048);
    if(ft!==null)peak=peak===null?ft:Math.max(peak,ft);
    return {x,y,ft,seconds:Math.round((p.ms-points[0].ms)/1000),gap:p.ms-prev.ms>60000};
  });
  const factor=Math.min(180/Math.max(1e-8,maxX-minX),96/Math.max(1e-8,maxY-minY));
  const indices=new Set([0,points.length-1]);
  const step=Math.ceil(points.length/54);
  for(let i=0;i<points.length;i+=step){
    let high=i,low=i;
    indices.add(i);
    for(let j=i;j<Math.min(i+step,points.length);j++){
      const ft=coords[j].ft;
      if(ft!==null&&ft>(coords[high].ft??-Infinity))high=j;
      if(ft!==null&&ft<(coords[low].ft??Infinity))low=j;
    }
    indices.add(high);indices.add(low);
  }
  let prev=-1;
  const samples:Sample[]=[...indices].sort((a,b)=>a-b).map(i=>{
    const p=coords[i],gap=coords.slice(prev+1,i+1).some(q=>q.gap);
    prev=i;
    return [p.seconds,Math.round(104+(p.x-(minX+maxX)/2)*factor),Math.round(62-(p.y-(minY+maxY)/2)*factor),p.ft,gap];
  });
  return {samples,peak,nearStart,nearEnd};
}
