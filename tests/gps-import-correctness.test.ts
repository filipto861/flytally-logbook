import assert from "node:assert/strict";
import test from "node:test";
import nextConfig from "../next.config.ts";
import { gpsFlightNightMinutesSuggestion,gpsNightMinutesSuggestion,gpsPfMovementDayNightSuggestion } from "../lib/civil-twilight.ts";
import { landingEntryCompliance } from "../lib/fcl050-compliance.ts";
import { gpsImportSourceRequirements } from "../lib/gps-import-integrity.ts";
import { blockEstimateUsed,blockTimesReady,gpsSourceReviewReady,partFacts,readTrackSource,reviewFor,withLandingSuggestion,withNightSuggestion } from "../lib/gps-import-review.ts";
import { landingsEntered } from "../lib/landing-evidence.ts";
import { pilotFlyingCountError,reviewWithLandingTotal,suggestedPilotFlyingCounts } from "../lib/pilot-flying.ts";
import { flightEnvelope,parseTrackFile,TRACK_PLANNED_ROUTE,TRACK_WITHOUT_POINTS,TRACK_WITHOUT_TIMES,trackImportProblem,trackPointsProblem,trackStats,type KmlPoint } from "../lib/track-processing.ts";
import { SERVER_ACTION_BODY_BYTES,TRACK_FILE_MAX_BYTES,trackDateCheck,trackFileSizeError } from "../lib/track-upload.ts";

const EASA_SEP=gpsImportSourceRequirements({evidence:"EASA",aircraftClass:"SEP",regulatoryCategory:"AEROPLANE",partFclCreditClass:""} as Parameters<typeof gpsImportSourceRequirements>[0]);

/** One point every 10 s: standing, airborne between the two times, standing again for `after` minutes. */
function log(takeoff:string,landing:string,{before=2,after=2}={}):KmlPoint[]{
  const start=Date.parse(takeoff),end=Date.parse(landing),points:KmlPoint[]=[];let lat=50;
  for(let time=start-before*60_000;time<=end+after*60_000;time+=10_000){
    const airborne=time>=start&&time<end;
    points.push({lat,lon:14,alt:airborne?700:250,time:new Date(time).toISOString()});
    if(airborne)lat+=0.0045;
  }
  return points;
}
const trkpt=(point:KmlPoint)=>`<trkpt lat="${point.lat}" lon="${point.lon}"><ele>${point.alt}</ele>${point.time?`<time>${point.time}</time>`:""}</trkpt>`;

test("PF counts are offered only while they fit the reviewed landing total",()=>{
  const facts=partFacts(log("2026-07-10T10:05:00Z","2026-07-10T10:45:00Z"));
  assert.deepEqual(suggestedPilotFlyingCounts(facts.pf,"1"),{takeoffsDay:"1",takeoffsNight:"0",approachesDay:"1",approachesNight:"0"});
  // The pilot corrected 1 detected landing to 4: one take-off and one approach would be wrong.
  const blank={takeoffsDay:"",takeoffsNight:"",approachesDay:"",approachesNight:""};
  assert.deepEqual(suggestedPilotFlyingCounts(facts.pf,"4"),blank);
  assert.deepEqual(suggestedPilotFlyingCounts(facts.pf,""),blank);
  assert.deepEqual(suggestedPilotFlyingCounts({status:"UNAVAILABLE"},"1"),blank);
});

test("PF take-offs cannot exceed the flight, a go-around adds an approach without a landing",()=>{
  const counts=(takeoffsDay:string,takeoffsNight:string,approachesDay:string,approachesNight:string)=>({takeoffsDay,takeoffsNight,approachesDay,approachesNight});
  assert.equal(pilotFlyingCountError(counts("3","1","2","2"),4),"");
  assert.equal(pilotFlyingCountError(counts("0","0","0","0"),4),"","another pilot flew them");
  assert.match(pilotFlyingCountError(counts("2","0","1","0"),1),/take-offs \(2\).*1 landing\./);
  assert.equal(pilotFlyingCountError(counts("1","0","2","1"),1),"");

  const base=withLandingSuggestion(reviewFor(log("2026-07-10T10:05:00Z","2026-07-10T10:45:00Z")),{status:"AVAILABLE",day:1,night:0,total:1});
  assert.equal(gpsSourceReviewReady({...base,pfMovement:"yes",...counts("1","0","1","0")},EASA_SEP),true);
  assert.equal(gpsSourceReviewReady({...base,pfMovement:"yes",...counts("1","0","3","0")},EASA_SEP),true);
  assert.equal(gpsSourceReviewReady({...base,pfMovement:"yes",...counts("1","0","100","0")},EASA_SEP),false,"above the field maximum");
  assert.equal(gpsSourceReviewReady({...base,pfMovement:"yes",...counts("2","0","1","0")},EASA_SEP),false);
  assert.equal(gpsSourceReviewReady({...base,pfMovement:"yes",...counts("","0","1","0")},EASA_SEP),false);
});

test("block times from GPS are estimates until the pilot enters or confirms them",()=>{
  const review=reviewFor(log("2026-07-10T10:05:00Z","2026-07-10T10:45:00Z"));
  assert.equal(blockEstimateUsed(review),true);
  assert.equal(blockTimesReady(review),false);
  assert.equal(blockTimesReady({...review,blockTimesConfirmed:true}),true);
  assert.equal(blockTimesReady({...review,offBlock:"09:58",offBlockSource:"MANUAL"}),false,"the other one is still an estimate");
  assert.equal(blockTimesReady({...review,offBlockSource:"MANUAL",onBlockSource:"MANUAL"}),true);
  assert.equal(blockTimesReady({...review,offBlock:"",onBlock:""}),true,"left out is not estimated");
});

test("landing and night suggestions never replace what the pilot typed",()=>{
  const review=reviewFor(log("2026-07-10T10:05:00Z","2026-07-10T10:45:00Z")),landing={status:"AVAILABLE",day:1,night:0,total:1} as const,night=(minutes:number)=>({status:"AVAILABLE",minutes}) as const;
  const suggested=withLandingSuggestion(review,landing);
  assert.deepEqual([suggested.landingsDay,suggested.landingsNight,suggested.landingSplitSource],["1","0","SUGGESTED"]);
  assert.equal(withLandingSuggestion(suggested,undefined).landingsDay,"","withdrawn when it does not apply to the aircraft");
  assert.equal(withLandingSuggestion(reviewWithLandingTotal(suggested,"3"),landing).landingsDay,"","one detected landing is no split of three");
  const typed={...review,landingsDay:"0",landingsNight:"1",landingSplitSource:"MANUAL"} as const;
  for(const value of [landing,undefined])assert.equal(withLandingSuggestion(typed,value),typed);

  assert.equal(withNightSuggestion(review,night(75)).nightTime,"1:15");
  assert.equal(withNightSuggestion(withNightSuggestion(review,night(75)),night(60)).nightTime,"1:00","follows the reviewed times");
  assert.equal(withNightSuggestion(withNightSuggestion(review,night(75)),{status:"UNAVAILABLE",reasons:["SEGMENT_GAP_TOO_LARGE"]}).nightTime,"");
  const manual={...review,nightTime:"0:10",nightTimeSource:"MANUAL"} as const;
  for(const value of [night(75),undefined])assert.equal(withNightSuggestion(manual,value),manual);
});

test("night time counts the reviewed flight, not the log around it",()=>{
  // Dark in Central Europe in December; the device kept recording for 15 minutes after landing.
  const points=log("2026-12-10T20:05:00Z","2026-12-10T20:32:00Z",{after:20});
  const times={date:"2026-12-10",offBlock:"20:00",takeoff:"20:05",landing:"20:32",onBlock:"20:37"};
  assert.deepEqual(gpsNightMinutesSuggestion(points),{status:"AVAILABLE",minutes:49},"the whole log");
  assert.deepEqual(gpsFlightNightMinutesSuggestion(points,times),{status:"AVAILABLE",minutes:37},"BLOCK, including the taxi before the first point");
  assert.deepEqual(gpsFlightNightMinutesSuggestion(points,{...times,offBlock:"",onBlock:""}),{status:"AVAILABLE",minutes:27},"AIR while BLOCK is not entered");
  assert.deepEqual(gpsFlightNightMinutesSuggestion(points,{...times,onBlock:"20:33"}),{status:"AVAILABLE",minutes:33},"follows a corrected time");
  assert.deepEqual(gpsFlightNightMinutesSuggestion(log("2026-12-10T23:50:00Z","2026-12-11T00:20:00Z"),{date:"2026-12-10",offBlock:"23:45",takeoff:"23:50",landing:"00:20",onBlock:"00:25"}),{status:"AVAILABLE",minutes:40},"across midnight");
  assert.deepEqual(gpsFlightNightMinutesSuggestion(log("2026-07-10T10:05:00Z","2026-07-10T10:45:00Z"),{date:"2026-07-10",offBlock:"10:00",takeoff:"10:05",landing:"10:45",onBlock:"10:50"}),{status:"AVAILABLE",minutes:0});
});

test("night time is left to the pilot when the reviewed times are not covered by the log",()=>{
  const points=log("2026-12-10T20:05:00Z","2026-12-10T20:32:00Z"),times={date:"2026-12-10",offBlock:"20:00",takeoff:"20:05",landing:"20:32",onBlock:"20:37"};
  const reasons=(patch:Partial<typeof times>,track=points)=>{const result=gpsFlightNightMinutesSuggestion(track,{...times,...patch});return result.status==="UNAVAILABLE"?result.reasons:result.minutes};
  assert.deepEqual(reasons({date:"2026-12-11"}),["FLIGHT_TIMES_OUTSIDE_TRACK"]);
  assert.deepEqual(reasons({offBlock:"",takeoff:""}),["FLIGHT_TIMES_MISSING"]);
  assert.deepEqual(reasons({offBlock:"19:40"}),["SEGMENT_GAP_TOO_LARGE"]);
  // A gap that reaches into the flight stays a gap, however little of it is inside.
  const gap=points.filter(point=>point.time!<"2026-12-10T20:10:00"||point.time!>"2026-12-10T20:28:00");
  assert.deepEqual(reasons({onBlock:"20:12",landing:"20:11"},gap),["SEGMENT_GAP_TOO_LARGE"]);
  assert.deepEqual(reasons({},points.map(point=>({...point,time:point.time!.replace("Z","")}))),["MISSING_OR_AMBIGUOUS_TIMESTAMP"]);
});

test("a planned route in a GPX file is not part of the flown track",()=>{
  const flown=log("2026-07-10T10:05:00Z","2026-07-10T10:45:00Z"),route=[{lat:51.5,lon:16},{lat:52.4,lon:17.5}].map(point=>`<rtept lat="${point.lat}" lon="${point.lon}"><ele>300</ele></rtept>`).join("");
  const track=`<trk><trkseg>${flown.map(trkpt).join("")}</trkseg></trk>`,plain=parseTrackFile(`<gpx>${track}</gpx>`,"a.gpx");
  for(const source of [`<gpx><rte>${route}</rte>${track}</gpx>`,`<gpx>${track}<rte>${route}</rte></gpx>`,`<gpx>${track}<trk><trkseg><trkpt lat="51.5" lon="16"/><trkpt lat="52.4" lon="17.5"></trkpt></trkseg></trk></gpx>`]){
    assert.deepEqual(parseTrackFile(source,"a.gpx"),plain);
  }
  assert.equal(trackImportProblem(`<gpx>${track}</gpx>`,"a.gpx",plain),"");
  const only=`<gpx><rte>${route}</rte></gpx>`;
  assert.deepEqual(parseTrackFile(only,"a.gpx"),[]);
  assert.equal(trackPointsProblem(only,"a.gpx",[]),TRACK_PLANNED_ROUTE);
});

test("a file without times cannot become a flight but stays usable as a route",()=>{
  const points=log("2026-07-10T10:05:00Z","2026-07-10T10:45:00Z").map(point=>({...point,time:null})),source=`<gpx><trk><trkseg>${points.map(trkpt).join("")}</trkseg></trk></gpx>`,parsed=parseTrackFile(source,"a.gpx");
  assert.ok(parsed.length>200);
  assert.equal(trackImportProblem(source,"a.gpx",parsed),TRACK_WITHOUT_TIMES);
  assert.equal(trackPointsProblem(source,"a.gpx",parsed),"");
  assert.equal(trackImportProblem("lat,lon","a.csv",[]),TRACK_WITHOUT_POINTS);
});

test("a track belongs to a flight only when the UTC date matches",()=>{
  const envelope=flightEnvelope(log("2026-06-17T10:05:00Z","2026-06-17T10:45:00Z")),status=(date:string,start="",of=envelope)=>trackDateCheck(date,start,of).status;
  assert.equal(status("2026-06-17"),"match");
  assert.equal(status("2026-06-17","09:50"),"match");
  assert.deepEqual(trackDateCheck("2026-05-01","",envelope),{status:"mismatch",flight:"2026-05-01",track:"2026-06-17 10:05",localDateHint:""});
  for(const date of ["2026-06-16","2026-06-18","","not a date"])assert.equal(status(date),"mismatch",date);
  // Around UTC midnight the record starts with Off-block, which can be on the day before Takeoff.
  const midnight=flightEnvelope(log("2026-06-17T00:02:00Z","2026-06-17T00:45:00Z"));
  assert.equal(status("2026-06-16","",midnight),"match");
  assert.equal(status("2026-06-16","23:50",midnight),"match");
  assert.equal(status("2026-06-17","00:00",midnight),"match");
  assert.equal(status("2026-06-17","",midnight),"mismatch","filled in, Off-block 23:57 would be a day late");
  assert.equal(status("2026-06-17","",flightEnvelope(log("2026-06-16T22:30:00Z","2026-06-16T23:10:00Z"))),"mismatch","a local date is not the UTC date");
  const hint=(date:string)=>{const result=trackDateCheck(date,"",envelope);return result.status==="mismatch"?result.localDateHint:null};
  for(const date of ["2026-06-16","2026-06-18"])assert.match(hint(date)??"",/use UTC.*local date.*one day/,date);
  for(const date of ["2026-06-15","2026-06-19","2025-06-17",""])assert.equal(hint(date),"",date);
  assert.equal(status("2026-06-17","",flightEnvelope([{lat:50,lon:14,alt:null,time:null},{lat:50.1,lon:14,alt:null,time:null}])),"unknown");
});

test("the track size limit fits into the request the server accepts",()=>{
  assert.equal(nextConfig.experimental?.serverActions?.bodySizeLimit,SERVER_ACTION_BODY_BYTES);
  assert.ok(SERVER_ACTION_BODY_BYTES<4_500_000,"Vercel functions refuse larger requests");
  // 20 flights with 40 fields each and the longest notes in three-byte characters.
  const form=20*(40*160+2000*3);
  assert.ok(TRACK_FILE_MAX_BYTES+form<SERVER_ACTION_BODY_BYTES);
  assert.equal(trackFileSizeError(TRACK_FILE_MAX_BYTES),"");
  assert.match(trackFileSizeError(TRACK_FILE_MAX_BYTES+1),/is 3\.6 MB.*up to 3\.5 MB/);
  assert.match(trackFileSizeError(5*1024*1024),/is 5\.0 MB/);
});

test("broken or hostile files are parsed in linear time",()=>{
  const fill=(piece:string)=>piece.repeat(Math.floor(TRACK_FILE_MAX_BYTES/piece.length));
  for(const [name,piece] of [["a.kml","<Track>"],["a.kml","<Track "],["a.kml","<gx:Track><when>"],["a.kml","<Placemark><Point>"],["a.kml","<Placemark><Point></Placemark>"],["a.kml","<coordinates>"],["a.gpx","<trkpt lat=\"50\" lon=\"14\">"],["a.gpx","<trkpt lat=\"50\" "],["a.gpx","<"],["a.kml","<a"]]){
    const source=fill(piece),started=performance.now();
    parseTrackFile(source,name);
    // Around 0.1 s when linear. The old parser needed minutes for a file of this size.
    assert.ok(performance.now()-started<5_000,`${name} ${piece}`);
  }
});

test("a very long log does not exceed the engine's argument limit",()=>{
  const points=Array.from({length:200_000},(_,index):KmlPoint=>({lat:50+index*1e-6,lon:14,alt:index%500,time:null}));
  const stats=trackStats(points);
  assert.deepEqual([stats.minAlt,stats.maxAlt],[0,499]);
  assert.equal(flightEnvelope(points).takeoffUtc,null);
});

test("detected facts of a part match the single detector calls",()=>{
  const points=log("2026-07-10T10:05:00Z","2026-07-10T10:45:00Z"),facts=partFacts(points);
  assert.equal(facts.credible,true);
  assert.equal(facts.quality.status,"good");
  assert.deepEqual(facts.detected,flightEnvelope(points));
  assert.deepEqual(facts.pf,gpsPfMovementDayNightSuggestion(points));
});

test("reading a track reports failures, and never those of a file that was replaced meanwhile",async()=>{
  const file=(text:()=>Promise<string>)=>({text}),good=file(async()=>"source"),broken=file(async()=>{throw new Error("gone")}),fail=()=>{throw new Error("bad")};
  assert.deepEqual(await readTrackSource(good,()=>true,source=>source.length),{track:6});
  assert.match((await readTrackSource(broken,()=>true,source=>source))?.error??"",/^Unable to read/);
  assert.match((await readTrackSource(good,()=>true,fail))?.error??"",/^Unable to process/);
  for(const [source,parse] of [[good,(value:string)=>value],[broken,(value:string)=>value],[good,fail]] as const)assert.equal(await readTrackSource(source,()=>false,parse),null);
});

test("a blank landing count is not zero landings",()=>{
  const form=(values:Record<string,string>)=>{const data=new FormData();for(const [name,value] of Object.entries(values))data.set(name,value);return data};
  assert.equal(landingsEntered(form({landingsDay:"",landingsNight:""})),false);
  assert.equal(landingsEntered(form({landingsDay:" "})),false);
  assert.equal(landingsEntered(form({landingsDay:"0",landingsNight:""})),true);
  assert.equal(landingsEntered(form({landingsDay:"",landingsNight:"1"})),true);
  const stored={landings_day:0,landings_night:0};
  assert.deepEqual(landingEntryCompliance(stored).map(issue=>[issue.code,issue.severity]),[["landings","error"]]);
  assert.deepEqual(landingEntryCompliance(stored,true),[]);
  assert.deepEqual(landingEntryCompliance({landings_day:0,landings_night:1}),[]);
  assert.deepEqual(landingEntryCompliance({...stored,certified_at:"2026-10-21"}),[],"a sealed record is not judged again");
});
