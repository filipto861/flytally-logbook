import assert from "node:assert/strict";
import test from "node:test";

import * as roleCrew from "../lib/role-crew.ts";
import { REGISTRATION_SEPARATORS,registrationKey } from "../lib/aircraft-registration.ts";
import { aircraftProfileRegulatoryCategory } from "../lib/aircraft-profile-context.ts";
import { flightCertificationCompliance,pilotFlyingCompliance } from "../lib/fcl050-compliance.ts";
import { aircraftContextRepairable } from "../lib/flight-aircraft-context-authority.ts";
import { shouldApplyAircraftProfileDefaults } from "../lib/flight-form-rules.ts";
import { parseFlightInput } from "../lib/flight-input.ts";
import { initialPilotFlyingAnswer,pilotFlyingUnconfirmed,reviewWithLandingTotal } from "../lib/pilot-flying.ts";

const OWN="Jan Novák";
const row=(columns:Record<string,unknown>={})=>({date:"2026-10-20",evidence:"EASA",registration:"OK-ABC",aircraft_make:"BRM Aero",aircraft_model:"Bristell B23",aircraft_class:"SEP",regulatory_category:"AEROPLANE",
  operation_type:"SP",engine_type:"SE",departure:"LKLT",arrival:"LKPR",off_block:"10:00",on_block:"11:00",block_minutes:60,role:"PIC",pic_minutes:60,starts:1,landings_day:1,commander:"",task:"Local flight",...columns});
const codes=(columns:Record<string,unknown>,name=OWN)=>flightCertificationCompliance(row(columns),name).filter(item=>item.severity==="error").map(item=>item.code);
const COPILOT={role:"CO-PILOT",operation_type:"MP",pic_minutes:0,copilot_minutes:60};

test("the commander follows the role until the pilot types a name",()=>{
  const forRole=(role:string,commander:string,typed=false)=>roleCrew.commanderForRole({role,commander,pilotName:OWN,typed});
  for(const role of ["PIC","SOLO","INSTRUCTOR","EXAMINER"])assert.equal(forRole(role,""),OWN,role);
  for(const role of ["CO-PILOT","CRUISE-RELIEF CO-PILOT","DUAL","SPIC","PICUS","SAFETY PILOT","PAX","OBSERVER",""]){
    assert.equal(forRole(role,OWN),"",`${role} takes the prefilled own name back`);
    assert.equal(forRole(role,"Eva Malá"),"Eva Malá",`${role} keeps another name`);
    assert.equal(forRole(role,OWN,true),OWN,`${role} keeps what the pilot typed`);
  }
  assert.equal(forRole("PIC","",true),"","a field the pilot emptied stays empty");
});

test("the pilot's own name is refused as PIC only where the pilot cannot be the PIC",()=>{
  for(const commander of [OWN,"jan novak","  JAN   NOVÁK ","SELF"])assert.deepEqual(codes({...COPILOT,commander}),["pic_is_self"],commander);
  assert.deepEqual(codes({...COPILOT,commander:"Eva Malá"}),[]);
  assert.deepEqual(codes({...COPILOT,commander:""}),["pic_name"]);
  assert.deepEqual(codes({role:"DUAL",pic_minutes:0,dual_minutes:60,instructor:OWN}),["pic_is_self"]);
  assert.deepEqual(codes({role:"PAX",pic_minutes:0,commander:OWN}),["pic_is_self"]);
  assert.deepEqual(codes({commander:OWN}),[]);
  assert.deepEqual(codes({...COPILOT,commander:OWN,certified_at:"2026-10-21"}),[],"a sealed record is not judged again");
  const sailplane={regulatory_category:"SAILPLANE",aircraft_class:"GLIDER",takeoff:"10:00",landing:"11:00",air_minutes:60,launches:1,launch_method:"WINCH"};
  assert.deepEqual(codes({...sailplane,role:"DUAL",pic_minutes:0,dual_minutes:60,instructor:OWN}),["pic_is_self"]);
});

test("a refused own name says what to do when the PIC is a namesake",()=>{
  const [refused]=flightCertificationCompliance(row({...COPILOT,commander:OWN}),OWN);
  assert.match(refused.message,/If the PIC has the same name as you, add something that tells you apart\./);
  assert.deepEqual(codes({...COPILOT,commander:`${OWN} (senior)`}),[]);
  const safety={role:"SAFETY PILOT",pic_minutes:0,commander:OWN};
  assert.deepEqual(codes(safety),["pic_is_self"]);
  assert.deepEqual(codes({...safety,connected_pic_user_id:"9002"}),[],"a connected PIC is identified by the account");
});

test("a PIC or SOLO flight cannot name someone else as commander",()=>{
  for(const role of ["PIC","SOLO"]){
    assert.deepEqual(codes({role,commander:"Eva Malá"}),["commander_not_self"],role);
    for(const commander of ["",OWN,"jan novak","SELF"])assert.deepEqual(codes({role,commander}),[],`${role} ${commander}`);
    assert.deepEqual(codes({role,commander:"Eva Malá",certified_at:"2026-10-21"}),[],"a sealed record is not judged again");
  }
  assert.deepEqual(codes({commander:"Eva Malá",evidence:"ULL",aircraft_class:"ULL",regulatory_category:"ULL"}),[],"EASA records only");
  assert.deepEqual(codes({commander:"Eva Malá",regulatory_category:"SAILPLANE",aircraft_class:"GLIDER",takeoff:"10:00",landing:"11:00",launches:1,launch_method:"WINCH"}),["commander_not_self"]);
});

test("class OTHER keeps no category and cannot be newly certified",()=>{
  for(const current of ["AEROPLANE","SAILPLANE","OTHER",""])assert.equal(aircraftProfileRegulatoryCategory("EASA","OTHER",current),"OTHER",current);
  for(const category of ["AEROPLANE","SAILPLANE","OTHER"])assert.ok(codes({aircraft_class:"OTHER",regulatory_category:category}).includes("aircraft_category"),category);
  assert.ok(!codes({aircraft_class:"OTHER",record_revision:2}).includes("aircraft_category"),"a correction keeps the context it was certified with");
  assert.ok(!codes({aircraft_class:"OTHER",certified_at:"2026-10-21"}).includes("aircraft_category"));
});

test("only a never certified draft with class OTHER may take the corrected aircraft",()=>{
  assert.equal(aircraftContextRepairable({aircraftClass:"OTHER",recordRevision:1}),true);
  assert.equal(aircraftContextRepairable({aircraftClass:"OTHER",recordRevision:2}),false,"a correction");
  assert.equal(aircraftContextRepairable({aircraftClass:"OTHER",recordRevision:1,certifiedAt:"2026-10-21"}),false);
  assert.equal(aircraftContextRepairable({aircraftClass:"SEP",recordRevision:1}),false);
  // Editing keeps the stored aircraft context unless the aircraft changes or its class was repaired.
  for(const [editing,next,repaired,expected] of [[true,"ok-abc",false,false],[true,"OK-XYZ",false,true],[true,"OK-ABC",true,true],[false,"OK-ABC",false,true]] as Array<[boolean,string,boolean,boolean]>)
    assert.equal(shouldApplyAircraftProfileDefaults(editing,"OK-ABC",next,repaired),expected,`${editing} ${next} ${repaired}`);
});

test("a stored flight needs a pilot-flying answer unless Yes is stored",()=>{
  assert.equal(pilotFlyingUnconfirmed(row({movement_evidence_recorded:false})),true);
  assert.equal(pilotFlyingUnconfirmed(row({movement_evidence_recorded:false}),"no"),false);
  assert.equal(pilotFlyingUnconfirmed(row({movement_evidence_recorded:true})),false);
  assert.equal(pilotFlyingUnconfirmed(row({movement_evidence_recorded:false}),"yes"),true,"an answer that was not stored is not accepted");
  assert.equal(pilotFlyingUnconfirmed(row({movement_evidence_recorded:true}),"no"),true);
  assert.equal(pilotFlyingUnconfirmed(row({movement_evidence_recorded:false}),"not-asked"),true,"EASA flights are always asked");
  assert.equal(pilotFlyingUnconfirmed(row({evidence:"ULL",aircraft_class:"ULL",regulatory_category:"ULL"}),"not-asked"),false);
  for(const [aircraftClass,category] of [["GLIDER","SAILPLANE"],["TMG","SAILPLANE"],["BALLOON","BALLOON"]])assert.equal(pilotFlyingUnconfirmed(row({aircraft_class:aircraftClass,regulatory_category:category})),false,aircraftClass);
  assert.deepEqual(pilotFlyingCompliance(row({certified_at:"2026-10-21",movement_evidence_recorded:false})),[]);
});

test("a form never starts with an answer the pilot has not stored as Yes",()=>{
  for(const stored of [undefined,false,true,1,"yes"])assert.equal(initialPilotFlyingAnswer({editing:false,stored}),"",`new flight, ${stored}`);
  for(const stored of [undefined,null,"",false,0,"0"])assert.equal(initialPilotFlyingAnswer({editing:true,stored}),"",`stored ${stored}`);
  for(const stored of [true,1,"1","true"])assert.equal(initialPilotFlyingAnswer({editing:true,stored}),"yes",`stored ${stored}`);
});

test("a changed landing total takes back a GPS Yes and its counts",()=>{
  const review={starts:"1",landingsDay:"1",landingsNight:"0",landingSplitSource:"SUGGESTED",pfMovement:"yes" as "yes"|"no"|"",takeoffsDay:"1",takeoffsNight:"0",approachesDay:"1",approachesNight:"0",note:"kept"};
  const cleared={starts:"3",pfMovement:"",takeoffsDay:"",takeoffsNight:"",approachesDay:"",approachesNight:"",note:"kept"};
  assert.deepEqual(reviewWithLandingTotal(review,"3"),{...cleared,landingsDay:"",landingsNight:"",landingSplitSource:"UNSET"});
  assert.deepEqual(reviewWithLandingTotal({...review,landingSplitSource:"MANUAL"},"3"),{...cleared,landingsDay:"1",landingsNight:"0",landingSplitSource:"MANUAL"},"a split the pilot typed stays");
  assert.equal(reviewWithLandingTotal({...review,pfMovement:"no"},"3").pfMovement,"no");
});

test("the form answer is Yes, No or missing, and anything else is refused",()=>{
  const parse=(answer?:string)=>{const form=new FormData();for(const [name,value] of Object.entries({date:"2026-08-28",registration:"OK-ABC",aircraftType:"BR23",aircraftClass:"SEP",evidence:"EASA",offBlock:"10:00",onBlock:"11:00",role:"PIC",billingBasis:"",landingsDay:"1",landingsNight:"0",takeoffsDay:"1",takeoffsNight:"0",approachesDay:"1",approachesNight:"0"}))form.set(name,value);if(answer!==undefined)form.set("movementEvidenceRecorded",answer);return parseFlightInput(form)};
  const stored=(answer?:string)=>{const {data}=parse(answer);return[data?.pilotFlying,data?.movementEvidenceRecorded,data?.takeoffsDay]};
  assert.deepEqual(stored("yes"),["yes",true,1]);
  assert.deepEqual(stored("no"),["no",false,0]);
  assert.deepEqual(stored(),["",false,0]);
  assert.match(parse("maybe").error??"",/Yes or No/);
});

test("spellings of one registration share a key",()=>{
  for(const spelling of ["OK-ABC","ok-abc"," OK ABC ","OKABC","OK–ABC"])assert.equal(registrationKey(spelling),"OKABC",spelling);
  // SQL drops REGISTRATION_SEPARATORS, so the list has to cover every space and dash.
  const separators=Array.from({length:0x10000},(_,code)=>String.fromCharCode(code)).filter(character=>/[\s\p{Pd}]/u.test(character));
  assert.deepEqual([...REGISTRATION_SEPARATORS].sort(),separators);
  assert.notEqual(registrationKey("OK-ABD"),registrationKey("OK-ABC"));
});
