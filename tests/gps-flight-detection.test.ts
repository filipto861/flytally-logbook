import assert from "node:assert/strict";
import test from "node:test";
import { airfieldLookupPoints,airportUnknown,detectGpsFlight,missingTimeText,type Airfield } from "../lib/gps-flight-detection.ts";
import { gpsLandingDayNightSuggestion,gpsPfMovementDayNightSuggestion } from "../lib/civil-twilight.ts";
import { detectionProblem,partFacts,possibleLandingsOpen,reviewFor,withDetection,withLandingSuggestion,withPilotEdit,withPossibleLanding } from "../lib/gps-import-review.ts";
import { utcParts } from "../lib/track-time.ts";
import { flightEnvelope,haversineKm,parseTrackFile,type KmlPoint } from "../lib/track-processing.ts";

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

/** Continues a log at another place, `pause` seconds later. */
function then(first:KmlPoint[],second:KmlPoint[],pause:number):KmlPoint[]{
  const shift=Date.parse(first.at(-1)!.time!)+pause*1000-START;
  return[...first,...second.map(point=>({...point,time:new Date(Date.parse(point.time!)+shift).toISOString()}))];
}
const AWAY=30,AWAY_FIELD={lat:50+AWAY/111.2,lon:14};

test("a descent near an airfield of unknown elevation is a question, at any height",()=>{
  for(const lowest of [GROUND+4,900]){
    const points=then(fly([...TAKEOFF,CRUISE]),fly([[30,150,lowest+350],[90,110,lowest],[15,95,lowest],[90,110,lowest+350],[300,150,lowest+350]],{northKm:AWAY}),600);
    const unknown=detectGpsFlight(points,[FIELD,{...AWAY_FIELD,elevationM:null}]);
    assert.deepEqual([unknown.touches.length,unknown.possible.map(event=>event.reason)],[0,["ground-unknown"]],String(lowest));
    const known=detectGpsFlight(points,[FIELD,{...AWAY_FIELD,elevationM:GROUND}]);
    assert.deepEqual([known.touches.length,known.possible.length],lowest===900?[0,0]:[1,0],String(lowest));
  }
});

test("missing altitudes written as 0 at the edge of a log are not the ground",()=>{
  const toAir=fly([...TAKEOFF,CRUISE]),fromAir=fly([CRUISE,[60,110,600],...LANDING]);
  for(const zeros of [1,3,6,10])for(const airfields of [[FIELD],[],null]){
    const end=detectGpsFlight(toAir.map((point,index)=>index>=toAir.length-zeros?{...point,alt:0}:point),airfields);
    assert.deepEqual([end.landingMissing,end.envelope.landingUtc,end.envelope.onBlockUtc],["in-flight",null,null],`last ${zeros}`);
    const start=detectGpsFlight(fromAir.map((point,index)=>index<zeros?{...point,alt:0}:point),airfields);
    assert.deepEqual([start.takeoffMissing,start.envelope.takeoffUtc],["in-flight",null],`first ${zeros}`);
  }
});

test("a fast run of zeros longer than a minute is a missing altitude, a shorter one is the runway",()=>{
  // The log begins on the runway: the zeros are fast, then the aircraft climbs away from the airfield.
  const from=(roll:number)=>fly([[roll,100,GROUND],[100,110,600],CRUISE,...LANDING]).map((point,index)=>index*5<=roll?{...point,alt:0}:point);
  assert.equal(detectGpsFlight(from(20),[FIELD]).takeoffMissing,null);
  assert.equal(detectGpsFlight(from(20),[]).takeoffMissing,"in-flight","nothing shows that these zeros are the ground");
  assert.notEqual(detectGpsFlight(from(300),[FIELD]).takeoffMissing,null);
});

test("slow flight at altitude is not the ground where the elevation is unknown",()=>{
  const climb:Leg[]=[...TAKEOFF,[600,110,1400]];
  for(const step of [20,30,35,40]){
    // A glider circles with a radius of 100 m, 25 s per turn, until the log ends.
    const base=fly(climb,{step}),last={...base.at(-1)!,lat:50+AWAY/111.2},end=Date.parse(last.time!)+900_000;
    const circles=Array.from({length:Math.floor(600/step)},(_,index)=>{const angle=(index+1)*step/25*2*Math.PI;return{lat:last.lat+.1/111.2*Math.sin(angle),lon:last.lon+.1/71.5*(1-Math.cos(angle)),alt:1400,time:new Date(end+(index+1)*step*1000).toISOString()}});
    for(const airfields of [[],null,[{...AWAY_FIELD,elevationM:null}]]){
      const flight=detectGpsFlight([...base,...circles],airfields);
      assert.ok(flight.landingMissing,`${step} s`);
      assert.deepEqual([flight.envelope.landingUtc,flight.envelope.onBlockUtc],[null,null]);
    }
  }
  const hover=detectGpsFlight(then(fly([...TAKEOFF,CRUISE]),fly([[60,150,900],[30,40,900],[600,0,900]],{northKm:AWAY}),900),[]);
  assert.equal(hover.landingMissing,"ground-unknown");
  assert.equal(hover.envelope.landingUtc,null);
  const balloon=detectGpsFlight(then(fly([[120,0,GROUND],[600,15,900]]),fly([[600,15,GROUND+20],[600,14,GROUND+20]],{northKm:AWAY}),600),[]);
  assert.equal(balloon.envelope.landingUtc,null,"a balloon that drifts low is not parked");
  assert.match(missingTimeText("landing","ground-unknown"),/does not know the elevation where the track ends/);
});

test("an aircraft parked at an unlisted strip still shows its take-off and landing",()=>{
  const flight=detectGpsFlight(fly([...TAKEOFF,CRUISE,...LANDING]),[]);
  assert.deepEqual([flight.takeoffMissing,flight.landingMissing],[null,null]);
});

test("a log without a gap is never said to have one",()=>{
  const slowClimb=fly([[120,0,GROUND],[600,15,GROUND+20],[600,20,GROUND+300],[600,60,GROUND+600],...LANDING]);
  const flight=detectGpsFlight(slowClimb,[FIELD]);
  assert.notEqual(flight.takeoffMissing,"coverage-gap");
  assert.doesNotMatch(missingTimeText("take-off","not-visible"),/gap/);
});

test("a low pass that keeps its speed is a question, a touch-and-go that slows down is counted",()=>{
  const circuit=(runway:number)=>detectGpsFlight(fly([...TAKEOFF,[60,110,600],[90,110,GROUND+4],[25,runway,GROUND+4],[90,110,600],...LANDING],{step:2}),[FIELD]);
  assert.deepEqual([circuit(110).touches.length,circuit(110).possible.map(event=>event.reason)],[0,["no-slowdown"]]);
  assert.deepEqual([circuit(75).touches.length,circuit(75).possible.length],[1,0]);
});

test("a touchdown inside a coverage gap is a question",()=>{
  const flight=detectGpsFlight(fly([...TAKEOFF,[60,110,600],[60,110,GROUND+70],[60,100,GROUND+70,"gap"],[60,110,600],...LANDING]),[FIELD]);
  assert.deepEqual([flight.touches.length,flight.possible.map(event=>event.reason)],[0,["coverage-gap"]]);
});

test("a stop away from every airfield is a question",()=>{
  const points=then(fly([...TAKEOFF,CRUISE]),fly([[60,110,600],[60,110,GROUND],[40,0,GROUND],[60,110,600],[300,150,900]],{northKm:AWAY}),600);
  const flight=detectGpsFlight(points,[FIELD]);
  assert.deepEqual([flight.touches.length,flight.possible.map(event=>event.reason)],[0,["stop-away-from-airfield"]]);
  assert.equal(detectGpsFlight(points,[FIELD,{...AWAY_FIELD,elevationM:GROUND}]).touches.length,1);
});

test("a full stop that the log shows is counted, however long it lasts",()=>{
  for(const stop of [30,200])assert.equal(detectGpsFlight(fly([...TAKEOFF,[60,110,600],[100,110,GROUND],[20,50,GROUND],[stop,0,GROUND],[20,60,GROUND],[100,110,600],...LANDING]),[FIELD]).touches.length,1,`${stop} s`);
});

test("a stop hidden in a gap is asked about while the airfields are unchecked, and the text does not name an airfield",()=>{
  const away=then(fly([...TAKEOFF,CRUISE]),fly([[60,110,600],[100,110,GROUND+20],[400,0,GROUND+20,"gap"],[100,110,600],[300,150,900]],{northKm:AWAY}),600);
  assert.deepEqual(detectGpsFlight(away,null).possible.map(event=>event.reason),["stop-in-gap-unchecked"]);
  assert.deepEqual(detectGpsFlight(away,[FIELD]).possible,[]);
  assert.deepEqual(detectGpsFlight(away,[FIELD,{...AWAY_FIELD,elevationM:GROUND}]).possible.map(event=>event.reason),["stop-in-gap"]);
});

test("a long slow log is examined in linear time",()=>{
  const points=Array.from({length:20_000},(_,index)=>({lat:50,lon:14+index*1e-6*(index<300?800:1),alt:index<100?GROUND:900,time:new Date(START+index*1000).toISOString()}));
  const started=performance.now();detectGpsFlight(points,[FIELD]);
  // It took more than 25 s when the ground was searched for every sample.
  assert.ok(performance.now()-started<5_000);
});

test("the import writes the UTC clock time whatever zone the file uses, and nothing without a zone",()=>{
  const points=fly([...TAKEOFF,CRUISE,...LANDING]),expected=reviewFor(points,detectGpsFlight(points,[FIELD]));
  assert.deepEqual([expected.date,expected.offBlock,expected.takeoff],["2026-07-10","09:57","10:02"]);
  const stamp=(time:string,offset:number,suffix:string)=>new Date(Date.parse(time)+offset*60_000).toISOString().slice(0,19)+suffix;
  const files:Array<[string,(time:(point:KmlPoint)=>string)=>string]>=[
    ["a.gpx",time=>`<gpx><trk><trkseg>${points.map(point=>`<trkpt lat="${point.lat}" lon="${point.lon}"><ele>${point.alt}</ele><time>${time(point)}</time></trkpt>`).join("")}</trkseg></trk></gpx>`],
    ["a.kml",time=>`<kml><gx:Track>${points.map(point=>`<when>${time(point)}</when>`).join("")}${points.map(point=>`<gx:coord>${point.lon} ${point.lat} ${point.alt}</gx:coord>`).join("")}</gx:Track></kml>`],
    ["a.csv",time=>`time,lat,lon,alt\n${points.map(point=>[time(point),point.lat,point.lon,point.alt].join()).join("\n")}`],
  ];
  const zone=process.env.TZ;
  try{
    for(const computer of ["UTC","Europe/Prague","America/Los_Angeles"]){
      process.env.TZ=computer;
      for(const [name,write] of files){
        const review=(offset:number,suffix:string)=>{const parsed=parseTrackFile(write(point=>stamp(point.time!,offset,suffix)),name);assert.ok(parsed.length>100,name);const flight=detectGpsFlight(parsed,[FIELD]);return{...reviewFor(parsed,flight),raw:flight.envelope.offBlockUtc}};
        for(const [offset,suffix] of [[0,"Z"],[120,"+02:00"],[-330,"-05:30"]] as const){
          const read=review(offset,suffix);
          assert.deepEqual([read.date,read.offBlock,read.takeoff,read.landing,read.onBlock],[expected.date,expected.offBlock,expected.takeoff,expected.landing,expected.onBlock],`${name} ${suffix} on a computer in ${computer}`);
        }
        const read=review(0,"");
        assert.deepEqual([read.date,read.offBlock,read.takeoff,read.landing,read.onBlock,read.raw],["","","","","",null],`${name} without a zone on a computer in ${computer}`);
      }
    }
  }finally{if(zone===undefined)delete process.env.TZ;else process.env.TZ=zone}
});

test("the server refuses an unanswered possible landing and a time that the track does not contain",()=>{
  const points=fly([[300,150,900],CRUISE,[100,110,GROUND+20],[400,0,GROUND+20,"gap"],[100,110,600],CRUISE,...LANDING]),flight=detectGpsFlight(points,[FIELD]),index=flight.possible[0].index;
  const fromTrack=utcParts(flightEnvelope(points).takeoffUtc)!.time;
  const check=(entered:string,times:Partial<Record<"offBlock"|"takeoff"|"landing"|"onBlock",string>>,answers:Record<number,string>)=>detectionProblem(points,flight,{entered,value:field=>times[field]??"",answer:event=>answers[event]??""});
  assert.match(check("",{},{}),/possible landing at \d\d:\d\d UTC that was not reviewed/);
  assert.match(check("",{},{[index]:"maybe"}),/not reviewed/);
  assert.match(check("",{},{[index+1]:"yes"}),/not reviewed/);
  assert.equal(check("",{},{[index]:"yes"}),"");
  assert.equal(check("",{},{[index]:"no"}),"");
  assert.equal(check("starts",{},{}),"");
  assert.match(check("starts",{takeoff:fromTrack},{}),/starts in flight, so it does not contain the take-off\. Enter the Takeoff time yourself/);
  assert.equal(check("starts,takeoff",{takeoff:fromTrack},{}),"","the pilot may type the same minute");
  assert.equal(check("starts",{takeoff:"01:23",landing:utcParts(flight.envelope.landingUtc)!.time},{}),"");
});

test("an altitude dip within a minute of the take-off is the take-off itself",()=>{
  const dip=(cruise:number)=>detectGpsFlight(fly([[120,0,GROUND],[20,60,GROUND],[30,110,GROUND+45],[cruise,110,GROUND+45],[10,80,GROUND+5],[60,110,600],CRUISE,...LANDING]),[FIELD]);
  assert.deepEqual([dip(5).touches.length,dip(5).possible.length],[0,0]);
  assert.equal(dip(60).touches.length+dip(60).possible.length,1,"later it is another circuit");
});

test("a ground sample after a coverage gap at the end of the log is not the landing",()=>{
  for(const height of [5,60,90,150])for(const gap of [110,300,670])for(const zeros of [1,2])for(const airfields of [[FIELD],[],null]){
    const approach=fly([...TAKEOFF,CRUISE,[100,110,GROUND+height]]),last=approach.at(-1)!,name=`${height} m, ${gap} s, ${zeros}, ${airfields?.length}`;
    const after=(count:number)=>Array.from({length:count},(_,index)=>({...last,lat:last.lat+.0004*(index+1),alt:0,time:new Date(Date.parse(last.time!)+(gap+index*5)*1000).toISOString()}));
    const flight=detectGpsFlight([...approach,...after(zeros)],airfields);
    // One zero proves nothing where no airfield is known.
    if(height===5&&(airfields?.length||zeros>1))assert.deepEqual([flight.landingMissing,flight.envelope.landingUtc],[null,last.time],name);
    else assert.ok(flight.landingMissing&&flight.envelope.landingUtc===null&&flight.envelope.onBlockUtc===null,name);
    if(height>5&&airfields?.length)assert.equal(flight.landingMissing,"coverage-gap",name);
  }
});

test("a take-off hidden between the last ground sample and the climb has no time",()=>{
  const climb=fly([[100,110,600],CRUISE,...LANDING]).map(point=>({...point,alt:point.alt!<=GROUND?0:point.alt}));
  for(const lowest of [60,90,150])for(const zeros of [1,2]){
    const start=climb.filter(point=>point.alt!==0||Date.parse(point.time!)>START+700_000).map(point=>({...point,alt:point.alt===0?0:Math.max(point.alt!,GROUND+lowest)}));
    const ground=Array.from({length:zeros},(_,index)=>({...start[0],alt:0,time:new Date(Date.parse(start[0].time!)-(300+index*5)*1000).toISOString()})).reverse();
    const flight=detectGpsFlight([...ground,...start],[FIELD]);
    assert.deepEqual([flight.takeoffMissing,flight.envelope.takeoffUtc],["coverage-gap",null],`${lowest} m, ${zeros}`);
  }
});

test("a slow climb after the take-off is not a landing",()=>{
  for(const kmh of [25,35,45])for(const step of [2,5,10,20])for(const airfields of [[FIELD],[{...FIELD,elevationM:null}],[],null]){
    const points=fly([[120,0,GROUND],[60,100,GROUND+10]],{step}),from=points.at(-1)!;
    for(let time=step;time<=600;time+=step)points.push({lat:from.lat+kmh*time/3600/111.2,lon:from.lon,alt:GROUND+10+940*time/600,time:new Date(Date.parse(from.time!)+time*1000).toISOString()});
    const flight=detectGpsFlight(points,airfields);
    assert.ok(flight.landingMissing,`${kmh} km/h, ${step} s`);
    assert.deepEqual([flight.envelope.landingUtc,flight.envelope.onBlockUtc],[null,null]);
  }
});

test("only a track that does not show the place leaves the airport blank",()=>{
  assert.deepEqual((["in-flight","ground-unknown","coverage-gap","not-visible",null] as const).map(airportUnknown),[true,true,false,false,false]);
});
