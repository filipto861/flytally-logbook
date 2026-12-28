import {optionalGpsNumber} from "./gps-track-number.ts";
import {trackTimestampBasis} from "./track-time.ts";
export type KmlPoint={lat:number;lon:number;alt:number|null;time:string|null};
export type TrackFileFormat="kml"|"gpx"|"csv";
export type TrackSource="adsbexchange"|"flightradar24"|"skydemon"|"generic";
export type TrackQualityStatus="good"|"review"|"poor";
export type TrackQuality={
  status:TrackQualityStatus;timedPoints:number;timestampCoverage:number;altitudeCoverage:number;
  largestGapMinutes:number;implausibleJumps:number;warnings:string[];
};
export type TrackInspection={format:TrackFileFormat;source:TrackSource;points:KmlPoint[];quality:TrackQuality};

const clean=(value:string)=>value.replace(/<!\[CDATA\[|\]\]>/g,"").trim();

/**
 * Elements of one name, each up to its nearest closing tag. The scan only moves forward and ends at
 * the first element that is never closed, so a broken file takes linear time.
 */
function* xmlElements(source:string,name:string):Generator<{attributes:string;body:string}>{
  const open=new RegExp(`<(?:\\w+:)?${name}\\b([^<>]*)>`,"gi"),close=new RegExp(`</(?:\\w+:)?${name}>`,"gi");
  for(let start=open.exec(source);start;start=open.exec(source)){
    if(start[1].endsWith("/")){yield{attributes:start[1],body:""};continue}
    close.lastIndex=open.lastIndex;const end=close.exec(source);if(!end)return;
    yield{attributes:start[1],body:source.slice(open.lastIndex,end.index)};
    open.lastIndex=close.lastIndex;
  }
}
function childText(source:string,name:string){for(const element of xmlElements(source,name))return clean(element.body)||null;return null}

function coordinate(value:string):KmlPoint|null{const numbers=clean(value).replaceAll(","," ").split(/\s+/).map(Number);if(numbers.length<2||!Number.isFinite(numbers[0])||!Number.isFinite(numbers[1])||Math.abs(numbers[0])>180||Math.abs(numbers[1])>90)return null;return{lon:numbers[0],lat:numbers[1],alt:Number.isFinite(numbers[2])?numbers[2]:null,time:null}}
function coordinateList(value:string){const out:KmlPoint[]=[];for(const token of clean(value).split(/\s+/)){const point=coordinate(token);if(point)out.push(point)}return out}
function descriptionTimes(value:string|null){if(!value)return[];return[...value.matchAll(/(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*(?:UTC|Z)/gi)].map(match=>`${match[1]}T${match[2]}Z`)}
function pushUnique(points:KmlPoint[],point:KmlPoint){const previous=points.at(-1);if(previous&&Math.abs(previous.lat-point.lat)<1e-7&&Math.abs(previous.lon-point.lon)<1e-7&&(previous.time||null)===(point.time||null))return;points.push(point)}
function normalize(points:KmlPoint[]){const unique:KmlPoint[]=[];points.forEach(point=>pushUnique(unique,point));const timed=unique.filter(point=>point.time&&Number.isFinite(Date.parse(point.time)));if(timed.length>=2)unique.sort((a,b)=>(a.time&&Number.isFinite(Date.parse(a.time))?Date.parse(a.time):Infinity)-(b.time&&Number.isFinite(Date.parse(b.time))?Date.parse(b.time):Infinity));return unique}

export function parseKml(source:string){
  const gx:KmlPoint[]=[];
  // ADSBexchange can emit many gx:Track blocks. Reading only the first one
  // turns a real route into a single dot, so every block is collected here.
  for(const track of xmlElements(source,"Track")){
    const times=[...xmlElements(track.body,"when")].map(item=>clean(item.body));let index=0;
    for(const item of xmlElements(track.body,"coord")){const point=coordinate(item.body);if(point){point.time=times[index]||null;pushUnique(gx,point)}index++}
  }
  if(gx.length>=2)return normalize(gx);

  // FR24-style Point fixes and visual LineStrings are parallel datasets. They
  // must not be mixed or an artificial line appears between unrelated streams.
  const pointStream:KmlPoint[]=[],lineStream:KmlPoint[]=[];
  for(const {body} of xmlElements(source,"Placemark")){const name=childText(body,"name"),description=childText(body,"description"),explicit=childText(body,"when")||childText(body,"begin")||descriptionTimes(name)[0]||null;
    for(const item of xmlElements(body,"Point")){const coordinates=childText(item.body,"coordinates");if(!coordinates)continue;const point=coordinateList(coordinates)[0];if(point){point.time=explicit;pushUnique(pointStream,point)}}
    for(const item of xmlElements(body,"LineString")){const coordinates=childText(item.body,"coordinates");if(!coordinates)continue;const times=descriptionTimes(description);coordinateList(coordinates).forEach((point,index)=>{point.time=times[index]||null;pushUnique(lineStream,point)})}
  }
  if(pointStream.filter(point=>point.time).length>=2)return normalize(pointStream);if(lineStream.length>=2)return normalize(lineStream);if(pointStream.length>=2)return normalize(pointStream);
  const fallback:KmlPoint[]=[];for(const block of xmlElements(source,"coordinates"))coordinateList(block.body).forEach(point=>pushUnique(fallback,point));return normalize(fallback.length?fallback:gx);
}

const hasUsableTime=(point:KmlPoint)=>Boolean(point.time)&&Number.isFinite(Date.parse(point.time!));

/**
 * Only recorded track points (<trk>) are the flown track. A planned route (<rte>) was not flown, and
 * once the file has timed points, a point without a time cannot be placed in the flight.
 */
function parseGpx(source:string){
  const points:KmlPoint[]=[];
  for(const {attributes,body} of xmlElements(source,"trkpt")){
    const lat=Number(attributes.match(/\blat=["']([^"']+)/i)?.[1]),lon=Number(attributes.match(/\blon=["']([^"']+)/i)?.[1]);
    if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180)continue;
    const altitudeText=childText(body,"ele"),altitude=altitudeText===null?null:Number(altitudeText);
    points.push({lat,lon,alt:altitude!==null&&Number.isFinite(altitude)?altitude:null,time:childText(body,"time")});
  }
  const timed=points.filter(hasUsableTime);
  return normalize(timed.length>=2?timed:points);
}

export const TRACK_WITHOUT_POINTS="No usable GPS track was found.";
export const TRACK_PLANNED_ROUTE="This GPX file contains only a planned route, not a recorded flight. Export the recorded track from your navigation app and choose that file.";
export const TRACK_WITHOUT_TIMES="This file has no usable times, so FlyTally cannot tell when the flight took place and will not guess. Enter the flight manually, save it, then add this file under GPS tracks on that flight. It is kept there as a route only.";
/** Why a parsed file cannot be shown as a flown track, or "" when it can. */
export function trackPointsProblem(source:string,fileName:string,points:KmlPoint[]){
  if(points.length>=2)return"";
  return trackFileFormat(source,fileName)==="gpx"&&/<(?:\w+:)?rtept\b/i.test(source)?TRACK_PLANNED_ROUTE:TRACK_WITHOUT_POINTS;
}
/** Why a parsed file cannot become a new flight, or "" when it can. */
export function trackImportProblem(source:string,fileName:string,points:KmlPoint[]){
  return trackPointsProblem(source,fileName,points)||(points.filter(hasUsableTime).length<2?TRACK_WITHOUT_TIMES:"");
}

function delimiterCount(line:string,delimiter:string){let quoted=false,count=0;for(let index=0;index<line.length;index++){const char=line[index];if(char==='"'){if(quoted&&line[index+1]==='"'){index++;continue}quoted=!quoted}else if(char===delimiter&&!quoted)count++}return count}
function csvCells(line:string,delimiter:string){const out:string[]=[],push=()=>{out.push(current.trim());current=""};let current="",quoted=false;for(let index=0;index<line.length;index++){const char=line[index];if(char==='"'){if(quoted&&line[index+1]==='"'){current+='"';index++}else quoted=!quoted}else if(char===delimiter&&!quoted)push();else current+=char}push();return out}
function normalizeHeader(value:string){return value.toLowerCase().replace(/[^a-z0-9]/g,"")}
function combineCsvTimestamp(dateValue:string|undefined,timeValue:string|undefined){const date=(dateValue||"").trim(),time=(timeValue||"").trim();if(!time)return date||null;if(/^\d{4}-\d{2}-\d{2}(?:[T ]|$)/.test(time))return time.replace(" ","T");if(/^\d{4}-\d{2}-\d{2}$/.test(date)&&/^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(time))return`${date}T${time}`;return time}
function parseCsv(source:string){
  const lines=source.replace(/^\uFEFF/,"").split(/\r?\n/);
  // A final CSV newline is not a data row; an internal blank row is missing
  // source evidence and must not be silently discarded from a flight track.
  while(lines.length&&!lines[lines.length-1].trim())lines.pop();
  if(lines.length<2||!lines[0].trim()||lines.slice(1).some(line=>!line.trim()))return[];
  const delimiter=[",",";","\t"].map(value=>({value,count:delimiterCount(lines[0],value)})).sort((a,b)=>b.count-a.count)[0]?.value||",";
  const headers=csvCells(lines[0],delimiter).map(normalizeHeader),at=(names:string[])=>headers.findIndex(header=>names.includes(header));
  const latIndex=at(["lat","latitude","latitudedeg","latitudedegrees"]),lonIndex=at(["lon","lng","long","longitude","longitudedeg","longitudedegrees"]),altIndex=at(["alt","altitude","elevation","ele","altm","altitudem","altitudemeters","altitudeft","altitudefeet","elevationft","elevationfeet","gpsaltitude"]),timeIndex=at(["time","timestamp","datetime","utc","utctime","dateandtime","gpstime"]),dateIndex=at(["date","utcdate","flightdate"]);
  if(latIndex<0||lonIndex<0)return[];
  const altitudeFeet=altIndex>=0&&/(ft|feet)$/.test(headers[altIndex]);
  // Shared optional source numeric decoder; missing is not zero.
  const number=optionalGpsNumber;
  const points:KmlPoint[]=[];
  for(const line of lines.slice(1)){
    const row=csvCells(line,delimiter),lat=number(row[latIndex]),lon=number(row[lonIndex]);
    // A missing/malformed coordinate invalidates this CSV rather than creating
    // a false 0° fix or silently skipping the damaged source sample.
    if(lat===null||lon===null||Math.abs(lat)>90||Math.abs(lon)>180)return[];
    const rawAlt=altIndex>=0?number(row[altIndex]):null;
    const time=timeIndex>=0?combineCsvTimestamp(dateIndex>=0?row[dateIndex]:undefined,row[timeIndex]):dateIndex>=0?combineCsvTimestamp(row[dateIndex],undefined):null;
    const alt=rawAlt!==null?rawAlt*(altitudeFeet?.3048:1):null;
    points.push({lat,lon,alt:Number.isFinite(alt)?alt:null,time});
  }
  return normalize(points);
}

export function trackFileFormat(source:string,fileName=""):TrackFileFormat{const lower=fileName.toLowerCase();if(lower.endsWith(".gpx")||/<(?:\w+:)?gpx\b/i.test(source))return"gpx";if(lower.endsWith(".csv")||(!source.includes("<")&&/[;,\t]/.test(source.split(/\r?\n/,1)[0])))return"csv";return"kml"}
export function trackSource(source:string,fileName=""):TrackSource{const haystack=`${fileName}\n${source.slice(0,20000)}`.toLowerCase();if(/adsb\s*exchange|adsbexchange/.test(haystack))return"adsbexchange";if(/flightradar\s*24|flightradar24|\bfr24\b/.test(haystack))return"flightradar24";if(/skydemon/.test(haystack))return"skydemon";return"generic"}
export function parseTrackFile(source:string,fileName=""){const format=trackFileFormat(source,fileName);return format==="gpx"?parseGpx(source):format==="csv"?parseCsv(source):parseKml(source)}

export const TRACK_GENERAL_IMPLAUSIBLE_SPEED_KMH=1200;
export const TRACK_SHORT_IMPLAUSIBLE_SPEED_KMH=1800;
export const haversineKm=(a:KmlPoint,b:KmlPoint)=>{const radius=6371.0088,p=Math.PI/180,dLat=(b.lat-a.lat)*p,dLon=(b.lon-a.lon)*p,q=Math.sin(dLat/2)**2+Math.cos(a.lat*p)*Math.cos(b.lat*p)*Math.sin(dLon/2)**2;return 2*radius*Math.asin(Math.sqrt(q))};
export function isImplausiblePositionTransition(a:KmlPoint,b:KmlPoint,durationSeconds:number){
  if(!Number.isFinite(durationSeconds)||durationSeconds<=0)return false;
  const distance=haversineKm(a,b),speed=distance/(durationSeconds/3600);
  return(distance>=2&&speed>TRACK_GENERAL_IMPLAUSIBLE_SPEED_KMH)||(distance>=.5&&speed>TRACK_SHORT_IMPLAUSIBLE_SPEED_KMH);
}
/** Not Math.min/max(...values): spreading a very long log exceeds the engine's argument limit. */
const lowest=(values:number[])=>values.reduce((a,b)=>Math.min(a,b),Infinity),highest=(values:number[])=>values.reduce((a,b)=>Math.max(a,b),-Infinity);
const seconds=(a:KmlPoint,b:KmlPoint)=>{if(!a.time||!b.time)return 0;const value=(Date.parse(b.time)-Date.parse(a.time))/1000;return Number.isFinite(value)&&value>0?value:0};
export function speeds(points:KmlPoint[]){const raw=points.map((point,index)=>{if(!index)return 0;const duration=seconds(points[index-1],point);return duration?Math.min(900,haversineKm(points[index-1],point)/(duration/3600)):0});return raw.map((_,index)=>{const window=raw.slice(Math.max(0,index-2),Math.min(raw.length,index+3)).sort((a,b)=>a-b);return window[Math.floor(window.length/2)]||0})}
const TOUCH_AND_GO_MIN_SPEED_KMH=28;
const TOUCH_AND_GO_MAX_SPEED_KMH=145;
const TOUCH_AND_GO_ALTITUDE_EVIDENCE_M=30;

/**
 * Some ADS-B sources write altitude 0 for "on the ground" next to real elevations. Read as a height it
 * looks like a sensor failure, so for detection such a point takes the altitude of the real sample
 * nearest in time. The stored and displayed track keeps the source value. Near sea level a genuine 0
 * differs little from its neighbours, so nothing is lost there.
 */
const GROUND_FLAG_MIN_ELEVATION_M=60;
export function hasGroundFlags(points:KmlPoint[]){return points.some(point=>point.alt===0)&&points.some(point=>point.alt!==null&&point.alt>=GROUND_FLAG_MIN_ELEVATION_M)}
export function withoutGroundFlags(points:KmlPoint[]):KmlPoint[]{
  if(!hasGroundFlags(points))return points;
  const real=(point:KmlPoint|undefined)=>point!==undefined&&point.alt!==null&&point.alt!==0;
  const before:number[]=[],after:number[]=[];
  points.forEach((point,index)=>{before[index]=real(point)?index:before[index-1]??-1});
  for(let index=points.length-1;index>=0;index--)after[index]=real(points[index])?index:after[index+1]??-1;
  return points.map((point,index)=>{
    if(point.alt!==0)return point;
    const left=before[index],right=after[index],leftIsNearer=right<0||left>=0&&seconds(points[left],point)<=seconds(point,points[right]);
    return{...point,alt:points[leftIsNearer?left:right].alt};
  });
}

const GROUND_FLAG_MAX_ROLL_SECONDS=60;
/** Pressure altitude differs from elevation by up to about this much (25 hPa). */
export const PRESSURE_ALTITUDE_ERROR_M=200;
const GROUND_FLAG_MAX_CLIMB_MPS=10;
const GROUND_FLAG_MAX_LEG_SECONDS=60;
/**
 * Points the source marks as on the ground. A zero can also mean that the altitude is missing, so a run
 * of zeros counts only when it fits a runway:
 * - no roll is fast for a whole minute;
 * - where `groundLevel` knows the ground, the nearest real altitude is one from which the aircraft can
 *   have been there; where it does not, the aircraft was also slow during the run.
 */
export function groundFlags(points:KmlPoint[],speed:number[],groundLevel:(point:KmlPoint)=>number|null=()=>null){
  const flagged=points.map(point=>point.alt===0);
  if(!hasGroundFlags(points))return flagged.fill(false);
  for(let start=0;start<points.length;start++){
    if(!flagged[start])continue;
    let end=start,slow=false,fastSeconds=0,longestFast=0;
    for(let index=start;index<points.length&&points[index].alt===0;index++){
      end=index;
      // At the edge of a log the smoothed speed is still that of the approach. A leg across a gap has no speed.
      const leg=index?seconds(points[index-1],points[index]):0;
      if(leg>0&&leg<=GROUND_FLAG_MAX_LEG_SECONDS&&haversineKm(points[index-1],points[index])/leg*3600<50)slow=true;
      if(speed[index]<50){slow=true;fastSeconds=0}
      else{if(index>start&&speed[index-1]>=50)fastSeconds+=seconds(points[index-1],points[index]);longestFast=Math.max(longestFast,fastSeconds)}
    }
    const beside=[[start-1,start],[end,end+1]].flatMap(([a,b])=>{
      const real=points[a]?.alt===0?points[b]:points[a],zero=points[a]?.alt===0?points[a]:points[b];
      if(!real||real.alt===null)return[];
      const level=groundLevel(zero);
      return[level===null?null:real.alt<=level+PRESSURE_ALTITUDE_ERROR_M+GROUND_FLAG_MAX_CLIMB_MPS*seconds(points[a],points[b])];
    });
    const fits=beside.every(value=>value!==false)&&(slow||beside.includes(true));
    if(!fits)flagged.fill(false,start,end+1);
    else if(longestFast>GROUND_FLAG_MAX_ROLL_SECONDS)for(let index=start;index<=end;index++)if(speed[index]>=50)flagged[index]=false;
    start=end;
  }
  return flagged;
}

/**
 * How far to look around a point. A phone logs every second and ADS-B every 5 to 30 s, so the window is
 * measured in time, with a few samples at least. A sample without a time counts as six seconds.
 */
const EVIDENCE_WINDOW_SECONDS=60;
const EVIDENCE_MIN_SAMPLES=3;
/** Two patterns this close are one touchdown seen twice, for example when a noisy log moves during a stop. */
export const SAME_TOUCHDOWN_SECONDS=60;
const UNTIMED_SAMPLE_SECONDS=6;
export const UNSEEN_STOP_SECONDS=90;
const LONG_STOP_SECONDS=90;
function evidenceClock(points:KmlPoint[]){
  let clock=0;
  return points.map((point,index)=>{
    if(index)clock+=hasUsableTime(point)&&hasUsableTime(points[index-1])?seconds(points[index-1],point):UNTIMED_SAMPLE_SECONDS;
    return clock;
  });
}
function evidenceWindow(clock:number[],index:number){
  let start=index,end=index;
  while(start>0&&(index-start<EVIDENCE_MIN_SAMPLES||clock[index]-clock[start-1]<=EVIDENCE_WINDOW_SECONDS))start--;
  while(end<clock.length-1&&(end-index<EVIDENCE_MIN_SAMPLES||clock[end+1]-clock[index]<=EVIDENCE_WINDOW_SECONDS))end++;
  return{start,end};
}

/** Flight splitting looks ten samples around a stop, touch-and-go detection looks the evidence window around it. */
const splitWindow=(points:KmlPoint[],index:number)=>({start:Math.max(0,index-10),end:Math.min(points.length,index+10)-1});
function groundEvents(points:KmlPoint[],window:(index:number)=>{start:number;end:number}){const speed=speeds(points),events:Array<{start:number;end:number;duration:number}>=[];let start=-1;for(let i=2;i<speed.length-2;i++){const slow=speed[i]<20;if(slow&&start<0&&speed.slice(window(i).start,i).some(value=>value>42))start=i;if(start>=0&&!slow&&speed.slice(i,window(i).end+1).some(value=>value>42)){const duration=seconds(points[start],points[i]);if(duration>0)events.push({start,end:i,duration});start=-1}}return events}

/**
 * Rolling T&G validation must only use altitude continuity from the physical
 * descent/minimum/climb evidence that qualified the candidate. This keeps an
 * unrelated later sensor/timestamp anomaly from invalidating the touchdown
 * merely because sparse sampling leaves it within an arbitrary point count.
 */
function hasImplausibleAltitudeJumpWithin(points:KmlPoint[],startIndex:number,endIndex:number){
  for(let cursor=Math.max(1,startIndex+1);cursor<=Math.min(points.length-1,endIndex);cursor++){
    const before=points[cursor-1].alt,after=points[cursor].alt,duration=seconds(points[cursor-1],points[cursor]);
    if(before===null||after===null||!Number.isFinite(before)||!Number.isFinite(after)||duration<=0||duration>15)continue;
    if(Math.abs(after-before)/duration>25)return true;
  }
  return false;
}

const GAP_CLIMB_MAX_RATE_MPS=10;
const GAP_CLIMB_CONFIRMED_M=20;
/**
 * ADS-B often loses an aircraft on the runway and finds it again well into the climb, so there is no
 * sample in between. The climb is still believed when its rate is possible and the next sample
 * confirms the height. A single altitude spike fails one of the two.
 */
function climbAcrossGap(points:KmlPoint[],index:number,climbEvidence:number){
  const altitude=points[index].alt!,duration=seconds(points[index],points[climbEvidence]),next=points[climbEvidence+1]?.alt??null;
  return duration>0&&(points[climbEvidence].alt!-altitude)/duration<=GAP_CLIMB_MAX_RATE_MPS&&next!==null&&next-altitude>=GAP_CLIMB_CONFIRMED_M;
}

/**
 * Detect a rolling touch-and-go that never becomes slow enough to create a
 * ground event. GPS altitude is deliberately only a secondary signal: the
 * aircraft must descend at least 30 m, reach a local minimum while still at a
 * plausible runway speed, and climb at least 30 m again. This keeps the first
 * take-off and final landing out of the count.
 */
function altitudeTouchAndGoIndices(points:KmlPoint[]){
  if(points.length<10||points.filter(point=>point.alt!==null&&Number.isFinite(point.alt)).length<8)return[];
  const speed=speeds(points),clock=evidenceClock(points),candidates:Array<{index:number;altitude:number}>=[];
  for(let index=4;index<points.length-4;index++){
    const altitude=points[index].alt,rollingSpeed=speed[index];
    if(altitude===null||!Number.isFinite(altitude)||rollingSpeed<TOUCH_AND_GO_MIN_SPEED_KMH||rollingSpeed>TOUCH_AND_GO_MAX_SPEED_KMH)continue;
    const {start:leftStart,end:rightEnd}=evidenceWindow(clock,index);
    const left=points.slice(leftStart,index).map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value));
    const right=points.slice(index+1,rightEnd+1).map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value));
    if(left.length<3||right.length<3)continue;
    const local=points.slice(index-2,index+3).map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value));
    if(!local.length||altitude>Math.min(...local)+2)continue;
    let descentEvidence=-1,climbEvidence=-1;
    for(let cursor=index-1;cursor>=leftStart;cursor--){const value=points[cursor].alt;if(value!==null&&Number.isFinite(value)&&value-altitude>=TOUCH_AND_GO_ALTITUDE_EVIDENCE_M){descentEvidence=cursor;break}}
    for(let cursor=index+1;cursor<=rightEnd;cursor++){const value=points[cursor].alt;if(value!==null&&Number.isFinite(value)&&value-altitude>=TOUCH_AND_GO_ALTITUDE_EVIDENCE_M){climbEvidence=cursor;break}}
    if(descentEvidence<0||climbEvidence<0)continue;
    // A single GPS edge must not create the complete post-touchdown climb.
    // Require one intermediate timed altitude sample that has already moved
    // above the candidate minimum before the +30 m climb anchor is accepted.
    let sustainedClimb=false;
    for(let cursor=index+1;cursor<climbEvidence;cursor++){
      const value=points[cursor].alt;
      if(value!==null&&Number.isFinite(value)&&value>altitude&&seconds(points[cursor-1],points[cursor])>0){sustainedClimb=true;break}
    }
    if(!sustainedClimb&&!climbAcrossGap(points,index,climbEvidence))continue;
    if(hasImplausibleAltitudeJumpWithin(points,descentEvidence,climbEvidence))continue;
    candidates.push({index,altitude});
  }
  const events:number[]=[];
  for(const candidate of candidates){
    const previous=events.at(-1);
    if(previous!==undefined&&clock[candidate.index]-clock[previous]<=SAME_TOUCHDOWN_SECONDS){if(candidate.altitude<(points[previous].alt??Infinity))events[events.length-1]=candidate.index}
    else events.push(candidate.index);
  }
  return events;
}

export function hasAirborneMovement(points:KmlPoint[]){
  if(points.length<2)return false;
  const distance=points.slice(1).reduce((total,point,index)=>total+haversineKm(points[index],point),0),duration=seconds(points[0],points.at(-1)!);
  const speed=speeds(points),maxSpeed=speed.length?highest(speed):0,alts=points.map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value)),altRange=alts.length>1?highest(alts)-lowest(alts):0;
  return (maxSpeed>=35||(maxSpeed>=18&&altRange>=35))&&(distance>=.7||duration>=60);
}

/** Automatic splitting is deliberately stricter than generic track validation. */
function hasCredibleSplitSection(points:KmlPoint[]){
  if(!hasAirborneMovement(points))return false;
  const distance=points.slice(1).reduce((total,point,index)=>total+haversineKm(points[index],point),0);
  // A short taxi/GPS speed burst followed by waiting can satisfy the generic
  // duration test. Do not turn it into a separate flight unless the section
  // contains at least one kilometre of actual tracked movement.
  return distance>=1;
}

export function trackQuality(points:KmlPoint[]):TrackQuality{
  const timedPoints=points.filter(point=>point.time&&Number.isFinite(Date.parse(point.time))).length,altitudePoints=points.filter(point=>point.alt!==null&&Number.isFinite(point.alt)).length;
  let largestGapSeconds=0,implausibleJumps=0;
  for(let index=1;index<points.length;index++){const duration=seconds(points[index-1],points[index]);if(duration>largestGapSeconds)largestGapSeconds=duration;if(duration>0&&isImplausiblePositionTransition(points[index-1],points[index],duration))implausibleJumps++}
  const timestampCoverage=points.length?timedPoints/points.length:0,altitudeCoverage=points.length?altitudePoints/points.length:0,warnings:string[]=[];
  if(points.length<4)warnings.push("Very few GPS points; review the route, airports and times carefully.");
  if(points.length>=2&&!hasAirborneMovement(points))warnings.push("No credible airborne movement was detected in this section.");
  if(timestampCoverage<.5)warnings.push("Most GPS points have no usable timestamp; enter and review UTC times manually.");else if(timestampCoverage<.9)warnings.push("Some GPS points have no usable timestamp; review detected times.");
  if(implausibleJumps)warnings.push(`${implausibleJumps} implausible position ${implausibleJumps===1?"jump was":"jumps were"} detected; review the map before saving.`);
  const largestGapMinutes=Math.round(largestGapSeconds/6)/10;if(largestGapMinutes>=30)warnings.push(`The track contains a ${Math.round(largestGapMinutes)} minute coverage gap; verify whether it is one flight or multiple flights.`);
  const status:TrackQualityStatus=points.length<2||!hasAirborneMovement(points)?"poor":warnings.length?"review":"good";
  return{status,timedPoints,timestampCoverage,altitudeCoverage,largestGapMinutes,implausibleJumps,warnings};
}
export function inspectTrackFile(source:string,fileName=""):TrackInspection{const format=trackFileFormat(source,fileName),points=parseTrackFile(source,fileName);return{format,source:trackSource(source,fileName),points,quality:trackQuality(points)}}

/**
 * Several import formats mark one stop both as a time gap and as a low-speed
 * ground event. Treating both markers as separate cuts creates a fake flight
 * of a few stationary points between the real flights. Collapse boundaries
 * whenever the points between them contain no credible airborne movement.
 */
function consolidateGroundCuts(points:KmlPoint[],rawCuts:number[]){
  const cuts=[...new Set(rawCuts)].sort((a,b)=>a-b).filter(value=>value>=1&&value<=points.length-3);if(!cuts.length)return cuts;
  const merged:number[]=[];
  for(const cut of cuts){const previous=merged.at(-1);if(previous!==undefined&&!hasCredibleSplitSection(points.slice(previous+1,cut+1))){merged[merged.length-1]=Math.round((previous+cut)/2)}else merged.push(cut)}
  while(merged.length&&!hasCredibleSplitSection(points.slice(0,merged[0]+1)))merged.shift();
  while(merged.length&&!hasCredibleSplitSection(points.slice(merged.at(-1)!+1)))merged.pop();
  return merged;
}
export function suggestedSplits(points:KmlPoint[]){
  const out:number[]=[];
  for(let i=1;i<points.length;i++){
    const gap=seconds(points[i-1],points[i]),endpoint=haversineKm(points[i-1],points[i]);
    // Be conservative: a long ADS-B/GPS outage while airborne is not a new
    // flight. Automatic time-gap cuts require both a substantial pause and
    // endpoints close enough to be compatible with a ground turnaround.
    if((gap>=5400&&endpoint<=50)||(gap>=3600&&endpoint<=12)||(gap>=1200&&endpoint<=3))out.push(i-1);
  }
  for(const event of groundEvents(points,index=>splitWindow(points,index)))if(event.duration>=90)out.push(Math.round((event.start+event.end)/2));
  return consolidateGroundCuts(points,out);
}
export type SplitSuggestion={index:number;reason:string;gapMinutes:number|null;endpointKm:number|null};
export type TouchAndGoEvent={index:number;time:string|null;signal:"speed"|"altitude";confidence:"high"|"medium"};
export function suggestedSplitDetails(points:KmlPoint[]):SplitSuggestion[]{
  return suggestedSplits(points).map(index=>{
    const next=points[index+1],current=points[index],gap=next&&current?seconds(current,next):0,endpoint=next&&current?haversineKm(current,next):0;
    if(gap>=1200)return{index,reason:`${Math.round(gap/60)} minute gap with endpoints ${endpoint.toFixed(1)} km apart.`,gapMinutes:Math.round(gap/60),endpointKm:Math.round(endpoint*10)/10};
    return{index,reason:"Extended ground stop between credible flight sections.",gapMinutes:null,endpointKm:null};
  });
}
function credibleTouchAndGoGroundEvent(points:KmlPoint[],event:{start:number;end:number;duration:number}){
  if(event.duration<=0)return false;
  const directSpeed=haversineKm(points[event.start],points[event.end])/(event.duration/3600);
  if(directSpeed>TOUCH_AND_GO_MAX_SPEED_KMH)return false;
  const altitudes=points.slice(event.start,event.end+1).map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value));
  if(altitudes.length>=2&&Math.max(...altitudes)-Math.min(...altitudes)>=TOUCH_AND_GO_ALTITUDE_EVIDENCE_M)return false;
  return true;
}

export function touchAndGoEvents(track:KmlPoint[]):TouchAndGoEvent[]{
  const points=withoutGroundFlags(track),clock=evidenceClock(points);
  const sameTouchdown=(a:number,b:number)=>Math.abs(clock[a]-clock[b])<=SAME_TOUCHDOWN_SECONDS;
  const events:TouchAndGoEvent[]=[];
  for(const event of groundEvents(points,index=>evidenceWindow(clock,index))){
    if(event.duration<=5||!credibleTouchAndGoGroundEvent(points,event))continue;
    // A stop is seen, not guessed: a long gap may as well hide a circuit.
    if(points.slice(event.start+1,event.end+1).some((point,offset)=>seconds(points[event.start+offset],point)>=UNSEEN_STOP_SECONDS))continue;
    // A long stop begins with the landing. Of a short one the middle is the better estimate.
    const index=event.duration>=LONG_STOP_SECONDS?event.start:Math.round((event.start+event.end)/2);
    if(!events.some(other=>sameTouchdown(other.index,index)))events.push({index,time:points[index]?.time||null,signal:"speed",confidence:"high"});
  }
  for(const index of altitudeTouchAndGoIndices(points))if(!events.some(event=>sameTouchdown(event.index,index)))events.push({index,time:points[index]?.time||null,signal:"altitude",confidence:"medium"});
  return events.sort((a,b)=>a.index-b.index);
}
export function landingCount(points:KmlPoint[]){return Math.max(1,1+touchAndGoEvents(points).length)}
export function splitPoints(points:KmlPoint[],indices:number[]){if(!indices.length)return[points];const parts:KmlPoint[][]=[];let start=0;for(const raw of indices){const index=Math.max(1,Math.min(points.length-2,raw)),part=points.slice(start,index+1);if(part.length>=2)parts.push(part);start=index+1}const tail=points.slice(start);if(tail.length>=2)parts.push(tail);return parts.length?parts:[points]}
export function trackStats(points:KmlPoint[]){const alts=points.map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value)),timed=points.filter(point=>point.time);return{pointCount:points.length,distanceKm:points.slice(1).reduce((total,point,index)=>total+haversineKm(points[index],point),0),startUtc:timed[0]?.time??null,endUtc:timed.at(-1)?.time??null,minAlt:alts.length?lowest(alts):null,maxAlt:alts.length?highest(alts):null}}
export function overview(points:KmlPoint[],max=180){if(points.length<=max)return points;const step=Math.ceil(points.length/max),out=points.filter((_,index)=>index===0||index===points.length-1||index%step===0);if(out.at(-1)!==points.at(-1))out.push(points.at(-1)!);return out.slice(0,max)}
export function localParts(iso:string|null){if(!iso)return null;const date=new Date(iso);if(Number.isNaN(date.getTime()))return null;const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Prague",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(date).map(part=>[part.type,part.value]));return{date:`${parts.year}-${parts.month}-${parts.day}`,time:`${parts.hour}:${parts.minute}`}}

/** Null without a time zone: the browser would read such a time in the zone of the pilot's computer. */
function shiftedIso(iso:string|null,minutes:number){if(!iso||trackTimestampBasis(iso)==="ambiguous")return null;const date=new Date(iso);if(Number.isNaN(date.getTime()))return null;return new Date(date.getTime()+minutes*60_000).toISOString()}
function median(values:number[]){const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)]}

/**
 * A take-off time needs more evidence than one fast GPS point. When altitude
 * data is usable, require a sustained fast run followed by a real climb and
 * return the first point clearly above the local ground baseline. This keeps
 * taxi/runway speed spikes out of the logbook time while retaining a speed-only
 * fallback for tracks without useful altitude data.
 */
function takeoffEvidenceIndex(points:KmlPoint[],speed:number[],evidence=withoutGroundFlags(points)){
  const altitudePoints=points.filter(point=>point.alt!==null&&Number.isFinite(point.alt)).length,altitudeCoverage=points.length?altitudePoints/points.length:0;
  for(let index=0;index<points.length;index++){
    if(speed[index]<40)continue;
    let end=index;
    while(end+1<points.length&&end-index<18){const elapsed=seconds(points[index],points[end+1]);if(elapsed>60)break;end++;if(elapsed===0&&end-index>=8)break}
    if(end===index)end=Math.min(points.length-1,index+8);
    const fastIndices:number[]=[];for(let cursor=index;cursor<=end;cursor++)if(speed[cursor]>=45)fastIndices.push(cursor);
    if(fastIndices.length<3)continue;
    const lastFast=fastIndices.at(-1)!,fastSpan=seconds(points[index],points[lastFast]);
    if(fastSpan<15&&fastIndices.length<5)continue;
    if(altitudeCoverage>=.35){
      const before=points.slice(Math.max(0,index-18),index+1).map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value));
      const future=points.slice(index,end+1).map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value));
      if(before.length>=3&&future.length>=3){
        const baseline=median(before);
        if(Math.max(...future)-baseline<25)continue;
        for(let cursor=index;cursor<=end;cursor++){
          const altitude=points[cursor].alt;
          if(speed[cursor]>=40&&altitude!==null&&Number.isFinite(altitude)&&altitude>=baseline+8&&!hasImplausibleAltitudeJumpWithin(evidence,Math.max(0,cursor-1),Math.min(end,cursor+2)))return cursor;
        }
        continue;
      }
    }
    return index;
  }
  return -1;
}

export type FlightEnvelope={
  takeoffIndex:number;landingIndex:number;offBlockUtc:string|null;takeoffUtc:string|null;
  landingUtc:string|null;onBlockUtc:string|null;departureCandidates:KmlPoint[];arrivalCandidates:KmlPoint[];
};

export function trackEndpointCandidates<T extends {lat:number;lon:number}>(points:T[],arrival:boolean,max=12,maxPathKm=22){
  const ordered=arrival?[...points].reverse():points,result:T[]=[];let pathKm=0;
  for(const point of ordered){if(result.length){pathKm+=haversineKm({...result.at(-1)!,alt:null,time:null},{...point,alt:null,time:null});if(pathKm>maxPathKm&&result.length>=3)break}result.push(point);if(result.length>=max)break}
  return result;
}

/** Rank an airport primarily against the actual edge of the track. */
export function airportCandidateScore(candidates:Array<{lat:number;lon:number}>,airport:{lat:number;lon:number}){
  if(!candidates.length)return{distanceKm:Infinity,score:Infinity};
  const distances=candidates.map(point=>haversineKm({lat:point.lat,lon:point.lon,alt:null,time:null},{lat:airport.lat,lon:airport.lon,alt:null,time:null})),distanceKm=distances[0],support=Math.min(...distances),near=distances.slice(0,Math.min(4,distances.length)).sort((a,b)=>a-b),median=near[Math.floor(near.length/2)]??support;
  return{distanceKm,score:distanceKm*.82+support*.10+median*.08};
}

export const BLOCK_ESTIMATE_TAXI_MINUTES=5;

/**
 * Detect the airborne portion without assuming that the file starts/ends at an airport. `groundLevel` is
 * the elevation of the airfield at a place, when it is known: it tells ground marks from missing altitudes.
 */
export function flightEnvelope(points:KmlPoint[],groundLevel?:(point:KmlPoint)=>number|null):FlightEnvelope{
  if(points.length<2)return{takeoffIndex:0,landingIndex:0,offBlockUtc:null,takeoffUtc:null,landingUtc:null,onBlockUtc:null,departureCandidates:points,arrivalCandidates:points};
  const speed=speeds(points),flagged=groundFlags(points,speed,groundLevel),alts=points.map(point=>point.alt).filter((value):value is number=>value!==null&&Number.isFinite(value));
  // The height that matters for the end of the flight is that of the last place, not of a lower airfield
  // visited earlier. When the source marks the end as ground, no height is needed: what is moving and unmarked is in the air.
  const floor=flagged.at(-1)?0:alts.at(-1)??null;
  const active=speed.map((value,index)=>!flagged[index]&&(value>=50||(value>=18&&floor!==null&&points[index].alt!==null&&points[index].alt!-floor>=45)));
  let first=takeoffEvidenceIndex(points,speed),last=-1;if(first<0)first=active.findIndex(Boolean);for(let index=active.length-1;index>=0;index--)if(active[index]){last=index;break}
  if(first<0||last<first){first=0;last=points.length-1}
  const takeoffIndex=Math.max(0,first),landingIndex=Math.min(points.length-1,last),takeoffUtc=points[takeoffIndex].time||points.find(point=>point.time)?.time||null,landingUtc=points[landingIndex].time||[...points].reverse().find(point=>point.time)?.time||null;
  // An estimate, never evidence: taxi is not measured. The pilot confirms or corrects it before it is stored.
  const offBlockUtc=shiftedIso(takeoffUtc,-BLOCK_ESTIMATE_TAXI_MINUTES),onBlockUtc=shiftedIso(landingUtc,BLOCK_ESTIMATE_TAXI_MINUTES);
  return{takeoffIndex,landingIndex,offBlockUtc,takeoffUtc,landingUtc,onBlockUtc,departureCandidates:trackEndpointCandidates(points,false),arrivalCandidates:trackEndpointCandidates(points,true)};
}
