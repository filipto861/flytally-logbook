// Pure geometry and chart helpers shared by the track players, the track map and the track read model.
const rad=Math.PI/180;
type Point={lat:number;lon:number};

/** Great-circle distance in km. */
export function trackLegKm(a:Point,b:Point){const dLat=(b.lat-a.lat)*rad,dLon=(b.lon-a.lon)*rad,q=Math.sin(dLat/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dLon/2)**2;return 12742.0176*Math.asin(Math.sqrt(q))}
/** Initial bearing from a to b, 0-360 degrees. */
export function trackBearing(a:Point,b:Point){const y=Math.sin((b.lon-a.lon)*rad)*Math.cos(b.lat*rad),x=Math.cos(a.lat*rad)*Math.sin(b.lat*rad)-Math.sin(a.lat*rad)*Math.cos(b.lat*rad)*Math.cos((b.lon-a.lon)*rad);return(Math.atan2(y,x)/rad+360)%360}
/** Hours from a to b; 0 when a time is missing or b is not later. */
export function elapsedHours(a?:string,b?:string){if(!a||!b)return 0;const ms=Date.parse(b)-Date.parse(a);return Number.isFinite(ms)&&ms>0?ms/3600000:0}
/** Points of an SVG polyline; the scale always includes 0. */
export function chartPolyline(values:number[],width:number,height:number){const finite=values.filter(Number.isFinite),lo=Math.min(...finite,0),hi=Math.max(...finite,1),range=hi-lo||1;return values.map((value,index)=>`${index/Math.max(1,values.length-1)*width},${height-(value-lo)/range*height}`).join(" ")}
/** Median of the finite values; 0 when there are none. */
export function median(values:number[]){const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);if(!sorted.length)return 0;const middle=Math.floor(sorted.length/2);return sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2}
