import assert from "node:assert/strict";
import test from "node:test";
import { airfieldLookupPoints,detectGpsFlight,type Airfield } from "../lib/gps-flight-detection.ts";
import { gpsLandingDayNightSuggestion,gpsPfMovementDayNightSuggestion } from "../lib/civil-twilight.ts";
import { partFacts,possibleLandingsOpen,reviewFor,withDetection,withLandingSuggestion,withPilotEdit,withPossibleLanding } from "../lib/gps-import-review.ts";
import { flightEnvelope,haversineKm,type KmlPoint } from "../lib/track-processing.ts";

const START=Date.parse("2026-07-10T10:00:00Z"),GROUND=250;
const FIELD:Airfield={lat:50,lon:14,elevationM:GROUND};
/** [seconds, speed in km/h, altitude at the end]; "gap" flies it without recording. */
type Leg=[seconds:number,kmh:number,altitude:number,gap?:"gap"];
/** A generated log. Every leg circles within 2 km of its place, so that only `northKm` decides which airfield is near. */
function fly(legs:Leg[],{step=5,northKm=0}={}):KmlPoint[]{
  const points:KmlPoint[]=[];let time=0,along=0,altitude=legs[0][2];
  const record=()=>{const angle=along/.9;points.push({lat:50+northKm/111.2+.9*Math.sin(angle)/111.2,lon:14+.9*(1-Math.cos(angle))/71.5,alt:altitude,time:new Date(START+time*1000).toISOString()})};
  record();
  for(const [seconds,kmh,target,gap] of legs){
    const climb=(target-altitude)/seconds;
    for(let done=step;done<=seconds;done+=step){time+=step;along+=kmh*step/3600;altitude+=climb*step;if(!gap||done+step>seconds)record()}
  }
  return points;
}
const TAKEOFF:Leg[]=[[120,0,GROUND],[20,60,GROUND],[100,110,600]],LANDING:Leg[]=[[100,110,GROUND],[20,50,GROUND],[120,0,GROUND]],CRUISE:Leg=[600,150,900];
const TOUCH_AND_GO:Leg[]=[[90,110,GROUND+4],[15,95,GROUND+4],[90,110,600]];
const at=(points:KmlPoint[],index:number)=>(Date.parse(points[index].time!)-START)/1000;

test("a log that starts or ends in flight gives no take-off or landing time",()=>{
  const whole=detectGpsFlight(fly([...TAKEOFF,CRUISE,...LANDING]),[FIELD]);
  assert.deepEqual([whole.takeoffMissing,whole.landingMissing],[null,null]);
  assert.ok(whole.envelope.takeoffUtc&&whole.envelope.landingUtc&&whole.envelope.offBlockUtc&&whole.envelope.onBlockUtc);

  const fromAir=fly([[300,150,900],CRUISE,[60,110,600],...LANDING]);
  for(const airfields of [[FIELD],[],null]){
    const flight=detectGpsFlight(fromAir,airfields);
    assert.equal(flight.takeoffMissing,"in-flight");
    assert.deepEqual([flight.envelope.takeoffUtc,flight.envelope.offBlockUtc],[null,null]);
    assert.ok(flight.envelope.landingUtc);
    assert.ok(flightEnvelope(fromAir).takeoffUtc,"the raw movement still has its first point");
  }
  const toAir=detectGpsFlight(fly([...TAKEOFF,CRUISE]),[FIELD]);
  assert.deepEqual([toAir.landingMissing,toAir.envelope.landingUtc,toAir.envelope.onBlockUtc],["in-flight",null,null]);
  assert.ok(toAir.envelope.takeoffUtc);
});

test("a take-off inside a long coverage gap has no time",()=>{
  const flight=detectGpsFlight(fly([[120,0,GROUND],[400,100,700,"gap"],CRUISE,...LANDING]),[FIELD]);
  assert.equal(flight.takeoffMissing,"coverage-gap");
  assert.equal(flight.envelope.takeoffUtc,null);
});

test("a log that begins just above the airfield keeps its first moment as the take-off",()=>{
  const flight=detectGpsFlight(fly([[10,110,GROUND+30],[80,110,600],CRUISE,...LANDING]),[FIELD]);
  assert.equal(flight.takeoffMissing,null);
  assert.ok(flight.envelope.takeoffUtc);
});

test("touch-and-goes count at an airfield at every sampling, and never on unchecked airfields",()=>{
  for(const step of [1,5,15]){
    const flight=detectGpsFlight(fly([...TAKEOFF,...TOUCH_AND_GO,[60,120,600],...TOUCH_AND_GO,...LANDING],{step}),[FIELD]);
    assert.equal(flight.touches.length,2,`${step} s`);
  }
  // The same pattern away from the airfield of the flight is airwork, unless another airfield is there.
  const base=fly([...TAKEOFF,CRUISE]),end=(Date.parse(base.at(-1)!.time!)-START)/1000;
  const away=[...base,...fly([[30,150,600],...TOUCH_AND_GO,[300,150,900]],{northKm:30}).map(point=>({...point,time:new Date(Date.parse(point.time!)+(end+600)*1000).toISOString()}))];
  assert.deepEqual([detectGpsFlight(away,[FIELD]).touches.length,detectGpsFlight(away,[FIELD]).ignored],[0,1]);
  assert.equal(detectGpsFlight(away,[FIELD,{lat:50+30/111.2,lon:14,elevationM:GROUND}]).touches.length,1);
  const unchecked=detectGpsFlight(away,null);
  assert.deepEqual([unchecked.touches.length,unchecked.possible.map(event=>event.reason)],[0,["airfields-unchecked"]]);
});

test("a low approach well above the ground of the log is not a touch-and-go",()=>{
  const flight=detectGpsFlight(fly([...TAKEOFF,[90,110,GROUND+70],[15,95,GROUND+70],[90,110,600],...LANDING]),[FIELD]);
  assert.deepEqual([flight.touches.length,flight.possible.length,flight.ignored],[0,0,1]);
});

test("a stop hidden in a coverage gap is asked about, not counted",()=>{
  const flight=detectGpsFlight(fly([...TAKEOFF,CRUISE,[100,110,GROUND+20],[400,0,GROUND+20,"gap"],[100,110,600],CRUISE,...LANDING]),[FIELD]);
  assert.equal(flight.touches.length+flight.possible.length,1);
  if(flight.touches.length)assert.fail("a landing nobody saw must not be counted");
  assert.equal(flight.possible[0].reason,"stop-in-gap");
});

test("altitude 0 beside real elevations means on the ground",()=>{
  const points=fly([...TAKEOFF,...TOUCH_AND_GO,CRUISE,...LANDING]).map(point=>({...point,alt:point.alt!<=GROUND+6?0:point.alt}));
  const flight=detectGpsFlight(points,[FIELD]);
  assert.equal(flight.touches.length,1);
  assert.deepEqual([flight.takeoffMissing,flight.landingMissing],[null,null]);
});

test("the lookup asks for the edges and every candidate, and not for the whole track",()=>{
  const points=fly([...TAKEOFF,...TOUCH_AND_GO,CRUISE,...LANDING]),places=airfieldLookupPoints(points);
  assert.ok(places.length>=4&&places.length<12,String(places.length));
  const touch=detectGpsFlight(points,[FIELD]).touches[0];
  assert.ok(places.some(place=>haversineKm({...place,alt:null,time:null},points[touch.index])<.001));
  assert.deepEqual(airfieldLookupPoints([]),[]);
});

test("nothing is classified as day or night for a landing the track does not contain",()=>{
  const points=fly([...TAKEOFF,CRUISE]),facts=partFacts(points,[FIELD]);
  assert.deepEqual([facts.landing.status,facts.pf.status],["UNAVAILABLE","UNAVAILABLE"]);
  const whole=fly([...TAKEOFF,CRUISE,...LANDING]);
  assert.equal(gpsLandingDayNightSuggestion(whole,detectGpsFlight(whole,[FIELD])).status,"AVAILABLE");
  assert.equal(gpsPfMovementDayNightSuggestion(whole,detectGpsFlight(whole,[FIELD])).status,"AVAILABLE");
});

test("the review leaves unknown times blank, and a later result never replaces what the pilot entered",()=>{
  const points=fly([[300,150,900],CRUISE,[60,110,600],...LANDING]),flight=detectGpsFlight(points,[FIELD]),review=reviewFor(points,flight);
  assert.deepEqual([review.offBlock,review.takeoff],["",""]);
  assert.match(review.landing,/^\d\d:\d\d$/);
  assert.equal(review.date,"2026-07-10");
  const typed=withPilotEdit(review,{takeoff:"09:41"}),later=withDetection(typed,points,flight);
  assert.equal(later.takeoff,"09:41");
  const cleared=withPilotEdit(review,{landing:""});
  assert.equal(withDetection(cleared,points,flight).landing,"","a time the pilot removed stays removed");

  const circuit=fly([...TAKEOFF,...TOUCH_AND_GO,...LANDING]),known=detectGpsFlight(circuit,[FIELD]),early={...reviewFor(circuit,known),starts:"1",blockTimesConfirmed:true,offBlock:"09:00"};
  const updated=withDetection(early,circuit,known);
  assert.equal(updated.starts,"2");
  assert.equal(updated.blockTimesConfirmed,false,"the confirmed estimate was another one");
  assert.equal(withDetection(withPilotEdit(early,{starts:"5"}),circuit,known).starts,"5");
});

test("a possible landing counts only after a Yes, and a total from the pilot settles it",()=>{
  const points=fly([...TAKEOFF,CRUISE,[100,110,GROUND+20],[400,0,GROUND+20,"gap"],[100,110,600],CRUISE,...LANDING]),facts=partFacts(points,[FIELD]),{flight}=facts,event=flight.possible[0].index;
  const review=withLandingSuggestion(reviewFor(points,flight),facts.landing);
  assert.deepEqual([review.starts,review.landingsDay,possibleLandingsOpen(review,flight)],["1","1",true]);
  const yes=withLandingSuggestion(withPossibleLanding(review,flight,event,"yes"),facts.landing);
  assert.deepEqual([yes.starts,yes.takeoffs,yes.landingsDay,possibleLandingsOpen(yes,flight)],["2","2","",false],"the split of one landing does not fit two");
  const no=withLandingSuggestion(withPossibleLanding(yes,flight,event,"no"),facts.landing);
  assert.deepEqual([no.starts,no.landingsDay,possibleLandingsOpen(no,flight)],["1","1",false]);
  const total=withPilotEdit(review,{starts:"3"});
  assert.equal(possibleLandingsOpen(total,flight),false);
  assert.equal(withPossibleLanding(total,flight,event,"yes").starts,"3");
});
