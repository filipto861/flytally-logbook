import assert from "node:assert/strict";
import test from "node:test";
import { parseFlightInput,ROLES } from "../lib/flight-input.ts";
import { blockingComplianceIssues,flightCertificationCompliance } from "../lib/fcl050-compliance.ts";

// The pilot's typed value is either stored exactly or refused with the field named.
// Nothing is reinterpreted, clamped or cut.
function flight(fields:Record<string,string>={}){
  const form=new FormData();
  const all={date:"2026-10-20",registration:"OK-ABC",aircraftType:"C172",evidence:"EASA",aircraftClass:"SEP",regulatoryCategory:"AEROPLANE",role:"PIC",operationType:"SP",engineType:"SE",
    departure:"LKPR",arrival:"LKTB",offBlock:"10:00",takeoff:"10:05",landing:"12:55",onBlock:"13:00",landingsDay:"1",landingsNight:"0",nightTime:"0:00",ifrTime:"0:00",billingBasis:"",billingShare:"1",...fields};
  for(const [name,value] of Object.entries(all))form.set(name,value);
  return form;
}
const glider=(fields:Record<string,string>={})=>flight({aircraftClass:"GLIDER",regulatoryCategory:"SAILPLANE",launchMethod:"WINCH",launches:"1",offBlock:"",onBlock:"",...fields});
const refused=(form:FormData,pattern:RegExp)=>{
  const parsed=parseFlightInput(form);
  assert.equal(parsed.data,undefined,`must be refused, got ${JSON.stringify(parsed.data)}`);
  assert.match(parsed.error??"",pattern);
};

const REJECTED=["1,5","1.5","1.30","130","1h30","1:5","1:75","1:60","-1:30","+1:30","0","90","1:30:00","001:30",":30","1:","1 30","1: 30","1:30 h","abc","NaN","1e2","25:00"];
const ACCEPTED:Array<[string,number]>=[["0:00",0],["0:05",5],["1:30",90],["01:30",90],["12:00",720],["",0],["   ",0],[" 1:30 ",90]];

for(const [name,label,key] of [["nightTime","Night time","nightMinutes"],["ifrTime","IFR time","ifrMinutes"]] as const){
  test(`${label} accepts only H:MM or an empty value`,()=>{
    for(const value of REJECTED)refused(flight({[name]:value}),new RegExp(`^${label}\\b`));
    for(const [value,minutes] of ACCEPTED){
      const parsed=parseFlightInput(flight({[name]:value,offBlock:"08:00",takeoff:"08:05",landing:"21:55",onBlock:"22:00"}));
      assert.equal(parsed.error,undefined,`${JSON.stringify(value)}: ${parsed.error}`);
      assert.equal(parsed.data?.[key],minutes,JSON.stringify(value));
    }
  });
}

test("AIR time has the same 18 hour limit as BLOCK when BLOCK is not recorded",()=>{
  refused(glider({takeoff:"10:00",landing:"09:55"}),/AIR time exceeds 18 hours/);
  assert.equal(parseFlightInput(glider({takeoff:"22:00",landing:"01:00"})).data?.picMinutes,180);
  assert.equal(parseFlightInput(glider({takeoff:"00:00",landing:"18:00"})).data?.picMinutes,1080);
  refused(flight({offBlock:"10:00",onBlock:"09:55",takeoff:"",landing:""}),/BLOCK time exceeds 18 hours/);
});

test("Night and IFR time are limited by BLOCK, or by AIR when BLOCK is missing",()=>{
  for(const [name,label] of [["nightTime","Night time"],["ifrTime","IFR time"]]){
    refused(glider({takeoff:"20:00",landing:"21:00",[name]:"1:01"}),new RegExp(`${label}.*cannot exceed AIR time`));
    assert.ok(parseFlightInput(glider({takeoff:"20:00",landing:"21:00",[name]:"1:00"})).data);
    refused(flight({[name]:"3:01"}),new RegExp(`${label}.*cannot exceed BLOCK time`));
    assert.ok(parseFlightInput(flight({[name]:"3:00"})).data);
    // Without any times there is nothing to compare with, but no flight is longer than 18 hours.
    refused(flight({offBlock:"",takeoff:"",landing:"",onBlock:"",[name]:"18:01"}),new RegExp(`${label}.*18 hours`));
    assert.ok(parseFlightInput(flight({offBlock:"",takeoff:"",landing:"",onBlock:"",[name]:"1:30"})).data);
  }
});

test("times in the wrong order are named instead of reported as a long taxi",()=>{
  refused(flight({offBlock:"10:00",takeoff:"09:50"}),/^Takeoff \(09:50\) is earlier than Off-block \(10:00\)/);
  refused(flight({landing:"13:10",onBlock:"13:00"}),/^On-block \(13:00\) is earlier than Landing \(13:10\)/);
  refused(flight({offBlock:"06:00",takeoff:"10:05"}),/^Taxi time exceeds 3 hours/);
  // Midnight between neighbouring times is not a wrong order.
  assert.equal(parseFlightInput(flight({offBlock:"23:55",takeoff:"00:05",landing:"00:50",onBlock:"01:00"})).data?.picMinutes,65);
});

test("dates later than tomorrow UTC are refused",()=>{
  const day=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
  refused(flight({date:"2099-01-01"}),/date.*future/i);
  refused(flight({date:day(3)}),/date.*future/i);
  assert.equal(parseFlightInput(flight({date:day(0)})).data?.date,day(0));
  const now=new Date("2026-12-31T23:30:00Z");
  assert.equal(parseFlightInput(flight({date:"2027-01-01"}),{now}).data?.date,"2027-01-01");
  assert.match(parseFlightInput(flight({date:"2027-01-02"}),{now}).error??"",/future/);
});

test("counts outside 0-99 are refused instead of cut",()=>{
  const pf={movementEvidenceRecorded:"yes",takeoffsDay:"1",takeoffsNight:"0",approachesDay:"1",approachesNight:"0"};
  for(const [field,label] of [["landingsDay","Day landings"],["landingsNight","Night landings"],["takeoffsDay","Day take-offs"],["takeoffsNight","Night take-offs"],["approachesDay","Day approaches"],["approachesNight","Night approaches"]]){
    for(const value of ["100","-1","1.5","2x"])refused(flight({...pf,[field]:value}),new RegExp(`^${label}`));
  }
  refused(glider({launches:"100"}),/^Launches/);
  const starts=flight({starts:"100"});starts.delete("landingsDay");starts.delete("landingsNight");
  refused(starts,/^Landings/);
  const parsed=parseFlightInput(flight({...pf,landingsDay:"99",landingsNight:""}));
  assert.equal(parsed.data?.landingsDay,99);
  assert.equal(parsed.data?.landingsNight,0);
});

test("a task or note that is too long is refused, never shortened",()=>{
  assert.equal(parseFlightInput(flight({task:"t".repeat(160)})).data?.task.length,160);
  refused(flight({task:"t".repeat(161)}),/^Task/);
  // The purpose text is stored in front of the task and shares the same limit.
  refused(flight({role:"DUAL",instructor:"Instructor",purposeSelectionPresent:"yes",purposeCode:"LAPL_FCL140A_REFRESHER",task:"t".repeat(150)}),/^Task .*training purpose.*from 150 to \d+ characters/);
  refused(flight({role:"DUAL",instructor:"Instructor",purposeSelectionPresent:"yes",purposeCode:"LAPL_FCL140A_REFRESHER",task:"t".repeat(161)}),/161 of 160 characters/);
  assert.equal(parseFlightInput(flight({note:"n".repeat(2000)})).data?.note.length,2000);
  refused(flight({note:"n".repeat(2001)}),/^Notes/);
  // Browsers count a line break as one character but submit it as CRLF.
  const lines=Array.from({length:1000},()=>"n").join("\r\n");
  assert.equal(parseFlightInput(flight({note:`${lines}n`})).data?.note,`${lines}n`);
});

test("ULL certification requires block time and matching function time, and nothing else",()=>{
  const ull={evidence:"ULL",regulatory_category:"ULL",aircraft_class:"ULL",role:"PIC",off_block:"10:00",on_block:"11:20",takeoff:"10:05",landing:"11:15",pic_minutes:80};
  const issues=(row:Record<string,unknown>)=>blockingComplianceIssues(flightCertificationCompliance(row));
  const codes=(row:Record<string,unknown>)=>issues(row).map(item=>item.code);
  assert.deepEqual(codes(ull),[],"no other FCL.050 field is demanded from a ULL record");
  assert.deepEqual(codes({...ull,takeoff:"",landing:""}),[],"AIR is not required");
  assert.deepEqual(codes({...ull,role:"DUAL",pic_minutes:0,dual_minutes:80}),[]);
  assert.deepEqual(codes({...ull,role:"INSTRUCTOR",instructor_minutes:80}),[]);
  assert.deepEqual(codes({...ull,role:"SAFETY PILOT",pic_minutes:0}),[],"reference roles carry no function time");
  for(const broken of [{pic_minutes:0},{pic_minutes:89},{pic_minutes:0,dual_minutes:80},{copilot_minutes:80},{role:"SAFETY PILOT"},{role:"",pic_minutes:0},{role:"INSTRUKTOR"}])
    assert.deepEqual(codes({...ull,...broken}),["function_time_allocation"],JSON.stringify(broken));
  // AIR only, no times at all, or half of BLOCK: always the same reason, whatever the role or stored minutes.
  const noBlock={off_block:"",on_block:""};
  for(const role of [...ROLES,"INSTRUKTOR",""])for(const times of [noBlock,{...noBlock,takeoff:"",landing:""},{off_block:null,on_block:null,takeoff:null,landing:null},{on_block:""},{off_block:""}])for(const pic_minutes of [0,70])
    assert.deepEqual(issues({...ull,role,pic_minutes,...times}).map(item=>item.message),["ULL flights need Off-block and On-block before they can be certified."],`${role} ${JSON.stringify(times)}`);
  assert.deepEqual(codes({...ull,on_block:"10:00",pic_minutes:0}),["flight_time"]);
  // A record that is already certified is not re-judged by a gate it never met.
  assert.deepEqual(codes({...ull,pic_minutes:0,certified_at:"2026-01-01T00:00:00Z"}),[]);
  assert.deepEqual(codes({...ull,...noBlock,takeoff:"",landing:"",certified_at:"2026-01-01T00:00:00Z"}),[]);
});
