import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evaluateBplTetheredRating,type BalloonFlight } from "../lib/balloon-recency.ts";
import { classRatingPrivileges,evaluatePassengerPrivilege,evaluateRevalidationPrivilege } from "../lib/class-rating-privilege.ts";
import { loadPassengerRecency } from "../lib/dashboard-passenger-overview.ts";
import { ROLES } from "../lib/flight-input.ts";
import { FLIGHT_PURPOSES } from "../lib/flight-purpose.ts";
import { assertFlightPurposeSchema,PURPOSE_MIGRATION_NAME } from "../lib/flight-purpose-schema.ts";
import { evaluateHelicopterPassengerCurrency,helicopterTypeRating,withHelicopterTypeRating,type HelicopterFlight } from "../lib/helicopter-recency.ts";
import { helicopterIdentity,typeRatingNames } from "../lib/helicopter-type-match.ts";
import { buildRecencyAudit } from "../lib/recency-audit.ts";
import { evaluateClassRevalidation,evaluateCustomRule,evaluatePassengerCurrencyMode,type CustomRecencyRule,type RecencyFlight } from "../lib/recency-engine.ts";
import { evaluatePassengerLandingIndicator } from "../lib/recency-landing-indicator.ts";
import { dashboardRecencyView,recencyOutcome,recencyPanelView,recordedStatusView } from "../lib/recency-status-view.ts";
import { evaluateSplPassenger,type SplFlight } from "../lib/spl-recency.ts";

const today="2026-12-01";
const flight=(changes:Partial<RecencyFlight>={}):RecencyFlight=>({date:"2026-11-20",evidence:"EASA",aircraftClass:"SEP",role:"PIC",minutes:60,movementEvidenceRecorded:true,landingsDay:3,landingsNight:0,takeoffsDay:3,takeoffsNight:0,approachesDay:3,approachesNight:0,...changes});
const spl=(role:string):SplFlight=>({date:"2026-11-20",regulatoryCategory:"SAILPLANE",aircraftClass:"GLIDER",role,minutes:60,airMinutes:60,launches:3,launchMethod:"WINCH",landingsDay:3,landingsNight:0,takeoffsDay:0,takeoffsNight:0,purposeCode:"",instructorSigned:false});
const values=(item:{requirements:Array<{current:number}>})=>item.requirements.map(requirement=>requirement.current);
const rule=(role:string,metric="flights"):CustomRecencyRule=>({id:"r1",name:"Rule",evidence:"ANY",aircraftClass:"ANY",role,metric,target:1,windowDays:90}) as unknown as CustomRecencyRule;

test("every storable role is credited the same way by each aeroplane reading, and FI equals INSTRUCTOR",()=>{
  const flying=["PIC","SOLO","CO-PILOT","DUAL","SPIC","PICUS","FI","INSTRUCTOR","EXAMINER"],commanding=["PIC","SOLO","FI","INSTRUCTOR","EXAMINER"];
  for(const role of [...ROLES,"INSTRUKTOR","COPILOT"]){
    const moves=[...flying,"INSTRUKTOR","COPILOT"].includes(role),pic=[...commanding,"INSTRUKTOR"].includes(role),flights=[flight({role})];
    assert.equal(evaluatePassengerCurrencyMode(flights,"SEP",false,today,"day").status==="current",moves,`FCL.060 ${role}`);
    assert.equal(evaluatePassengerLandingIndicator(flights,"SEP",false,today,"day").status==="current",moves,`landing indicator ${role}`);
    const revalidation=evaluateClassRevalidation({aircraftClass:"SEP",validUntil:"2026-12-20",qualificationId:1,flights,evidence:[],today});
    assert.equal(revalidation.requirements.find(item=>item.id==="pic-time")?.current,pic?1:0,`FCL.740.A PIC ${role}`);
    assert.equal(evaluateCustomRule(rule("ANY","pic_hours"),flights,today).status==="current",pic,`custom PIC hours ${role}`);
  }
  assert.equal(evaluateCustomRule(rule("INSTRUCTOR"),[flight({role:"FI"})],today).status,"current");
  assert.equal(evaluateCustomRule(rule("FI"),[flight({role:"INSTRUCTOR"})],today).status,"current");
});

test("FI equals INSTRUCTOR for sailplane passengers and the tethered balloon rating",()=>{
  for(const role of ROLES){
    const command=["PIC","FI","INSTRUCTOR","EXAMINER"].includes(role);
    assert.equal(evaluateSplPassenger([spl(role)],today,"SAILPLANE").status==="current",command,`SFCL.160(e) ${role}`);
  }
  const tethered=(role:string)=>evaluateBplTetheredRating([{date:"2026-11-20",balloonClass:"HOT_AIR",balloonGroup:"A",operation:"TETHERED",role,minutes:60,airMinutes:60,takeoffs:1,landings:1,purposeCode:"",instructorSigned:false} as unknown as BalloonFlight],today);
  assert.deepEqual(values(tethered("FI")),values(tethered("INSTRUCTOR")));
});

test("the evidence list names the same flights the result counted",()=>{
  const audited={...flight({role:"FI"}),id:5,registration:"OK-FIA",departure:"LKLT",arrival:"LKLT"};
  const evaluation=evaluatePassengerCurrencyMode([audited],"SEP",false,today,"day");
  assert.equal(buildRecencyAudit(evaluation,[audited],[],today).rows.length,1);
  const both=classRatingPrivileges(["PPL(A)"],[{id:1,licence_type:"PPL(A)",qualification_type:"SEP(land)",validity_mode:"date",valid_until:"2027-05-01"},{id:2,licence_type:"PPL(A)",qualification_type:"SEP(sea)",validity_mode:"date",valid_until:"2027-05-01"}],today);
  for(const privilege of both){
    const rows=buildRecencyAudit(evaluatePassengerPrivilege([audited],privilege,false,today,"day"),[audited],[],today).rows;
    assert.deepEqual(rows.map(row=>[row.status,row.issue]),[["limited","The flight does not record land or sea"]]);
  }
});

const sep=(qualification_type:string,valid_until:string,licence_type="PPL(A)")=>({id:1,licence_type,qualification_type,validity_mode:"date",valid_until});
test("land and sea ratings are never credited from the same unattributed flights",()=>{
  const flights=Array.from({length:12},()=>flight());
  const check=(rows:Array<Record<string,unknown>>)=>{
    const privileges=classRatingPrivileges([],rows,today);
    return privileges.map(item=>[item.label,evaluatePassengerPrivilege(flights,item,false,today,"day").status,evaluateRevalidationPrivilege(item,privileges,flights,[],today)?.id]);
  };
  assert.deepEqual(check([sep("SEP(land)","2027-01-15"),sep("SEP(sea)","2027-01-15")]),[["SEP(land)","attention","fcl740a-sep"],["SEP(sea)","attention","fcl740a-sep-sea"]]);
  assert.deepEqual(check([sep("SEP(land)","2027-01-15"),sep("SEP(sea)","2026-11-30")]),[["SEP(land)","attention","fcl740a-sep"],["SEP(sea)","not-current","fcl740a-sep-sea"]]);
  assert.deepEqual(check([sep("SEP(sea)","2027-01-15")]),[["SEP(sea)","current","fcl740a-sep-sea"]]);
  assert.deepEqual(check([sep("SEP","2027-01-15")]),[["SEP","current","fcl740a-sep"]]);
});

test("the helicopter passenger item needs a valid type rating for the stored type",()=>{
  const flown:HelicopterFlight={date:"2026-11-20",helicopterType:"R44 Raven II",regulatoryCategory:"HELICOPTER",role:"PIC",minutes:60,movementEvidenceRecorded:true,takeoffsDay:3,takeoffsNight:0,approachesDay:3,approachesNight:0,landingsDay:3,landingsNight:0,purposeCode:"",instructorSigned:false};
  const type="R44 Raven II",item=evaluateHelicopterPassengerCurrency([flown],today,type);
  assert.equal(item.status,"current");
  const rated=(rows:Array<Record<string,unknown>>)=>{const result=withHelicopterTypeRating(item,type,helicopterTypeRating(rows,helicopterIdentity([{make:"ROBINSON",model:type}]),today));return[result.status,result.badge]};
  const row=(name:string,valid_until:string,licence_type="PPL(H)")=>({licence_type,qualification_type:name,qualification_family:"CLASS_TYPE",regulatory_category:"HELICOPTER",privilege_role:"PILOT",qualification_scope:name,classification_source:"USER_CONFIRMED",validity_mode:"date",valid_until});
  assert.deepEqual(rated([row("R44","2027-06-30")]),[item.status,item.badge]);
  assert.deepEqual(rated([row("R44","2026-11-30")]),["not-current","RATING EXPIRED"]);
  assert.deepEqual(rated([row("R44","")]),["attention","DATE NEEDED"]);
  assert.deepEqual(rated([row("R22","2027-06-30")]),["attention","LIMITED DATA"]);
  assert.deepEqual(rated([]),["attention","LIMITED DATA"]);
  assert.deepEqual(rated([row("R44","2020-01-01","LAPL(H)")]),[item.status,item.badge],"LAPL(H) types carry no rating expiry");
});

type CatalogueEntry={icao:string;make:string;model:string;category:string};
const helicopters=(JSON.parse(readFileSync(new URL("../data/aircraft-type-catalog.json",import.meta.url),"utf8")) as CatalogueEntry[]).filter(entry=>entry.category==="Helicopter");
const named=(rating:string)=>helicopters.filter(entry=>typeRatingNames(rating,helicopterIdentity([{make:entry.make,model:entry.model,icao:entry.icao}])));

test("common type ratings name the helicopters of FlyTally's own catalogue, and no others",()=>{
  // Every catalogue helicopter that a rating names must carry one of these ICAO codes.
  const ratings:Array<[string[],string[],string]>=[
    [["R44","R-44","R 44","r44 (H)","ROBINSON R44"],["R44"],"R-44 Raven"],
    [["R22"],["R22"],"R-22 Beta"],[["R66"],["R66"],"R-66"],[["R22/R44"],["R22","R44"],"R-44 Astro"],
    [["CABRI G2","G2 Cabri"],["G2CA"],"G-2 Cabri"],
    [["EC135","EC 135","EC135/635"],["EC35"],"EC-135 Bluecopter"],
    [["EC120"],["EC20"],"EC-120 Stylence"],
    [["AS350","AS350/EC130"],["AS50","EC30"],"AS-350 Squirrel"],
    [["BELL 206","Bell206","BELL 206/206L"],["B06"],"206B JetRanger"],
    [["BELL 206L"],["B06"],"206L LongRanger"],
  ];
  for(const [names,codes,model] of ratings)for(const rating of names){
    const found=named(rating);
    assert.ok(found.some(entry=>entry.model===model),`${rating} should name ${model}`);
    assert.deepEqual([...new Set(found.map(entry=>entry.icao))].filter(code=>!codes.includes(code)),[],rating);
  }
  // Typed as the ICAO code, or a helicopter saved with its short designator only.
  assert.ok(named("EC35").length>0);
  assert.equal(typeRatingNames("R44",helicopterIdentity([{type:"R44"}])),true);
  assert.equal(typeRatingNames("R44",helicopterIdentity([{type:"R44 Raven II"}])),true);
});

test("a type rating does not name a longer or shortened type",()=>{
  const names=(rating:string,make:string,model:string,icao="")=>typeRatingNames(rating,helicopterIdentity([{make,model,icao}]));
  assert.equal(names("BELL 206","BELL","206LT TwinRanger","B06T"),false);
  assert.equal(names("BELL 206","TRIDAIR BELL","206L-ST Gemini ST","B06T"),false);
  assert.equal(names("206","PANHA","2061"),false);
  assert.equal(names("B06","BELL","206LT TwinRanger","B06T"),false);
  assert.equal(names("44","ROBINSON","R-44 Raven"),false);
  assert.equal(names("AS350B/B2","BRANTLY","B-2"),false);
  assert.equal(names("","ROBINSON","R-44"),false);
  assert.equal(typeRatingNames("R44",helicopterIdentity([])),false);
});

test("an SPL or BPL rating never becomes an aeroplane class privilege",()=>{
  const splTmg={id:9,licence_type:"SPL",qualification_type:"TMG",validity_mode:"unlimited"};
  assert.deepEqual(classRatingPrivileges(["SPL"],[splTmg],today),[]);
  assert.deepEqual(classRatingPrivileges(["SPL"],[{...splTmg,validity_mode:"date",valid_until:""}],today),[]);
  assert.deepEqual(classRatingPrivileges(["BPL"],[{...splTmg,licence_type:"BPL"}],today),[]);
  const both=classRatingPrivileges(["PPL(A)","SPL"],[sep("TMG","2026-11-01"),splTmg],today);
  assert.deepEqual(both.map(item=>[item.aircraftClass,item.validity]),[["TMG","expired"]]);
});

test("nothing evaluated is neutral on the dashboard, the recency panel and the credentials overview",()=>{
  const none={evaluatedCount:0,reviewCount:0,dueSoonCount:0};
  assert.equal(recencyOutcome(none),"not-evaluated");
  assert.equal(recencyOutcome({...none,dueSoonCount:1}),"not-evaluated");
  const dashboard=dashboardRecencyView("not-evaluated"),panel=recencyPanelView(none),overview=recordedStatusView({recencyItems:0,recencyAttention:0,recordAttention:0});
  assert.equal(dashboard.tone,"unknown");assert.equal(dashboardRecencyView(null).tone,"unknown");
  assert.equal(panel.badge,"record-status");assert.equal(overview.badge,"record-status");assert.equal(overview.hero,"no-data");
  for(const text of [dashboard.headline,panel.label,overview.title,overview.label,overview.detail])assert.doesNotMatch(text,/\b(ok|current)\b/i);
  assert.deepEqual([dashboardRecencyView("ok").tone,recencyPanelView({...none,evaluatedCount:2}).badge,recordedStatusView({recencyItems:2,recencyAttention:0,recordAttention:0}).label],["ok","status-on","CURRENT"]);
  assert.equal(dashboardRecencyView("ok").headline,"Last check: OK","green names a past check, not a current privilege");
  assert.equal(dashboardRecencyView("warning").headline,"Last check: Due soon");
  assert.equal(dashboardRecencyView("attention").headline,"Last check: Needs review","attention is no proof of NOT CURRENT");
  assert.equal(dashboardRecencyView(null).headline,"Not assessed");
  assert.equal(recordedStatusView({recencyItems:2,recencyAttention:0,recordAttention:0}).title,"Everything recorded looks current");
  assert.deepEqual([dashboardRecencyView("attention").tone,recencyPanelView({...none,reviewCount:1}).badge],["review","status-warning"]);
  assert.equal(recordedStatusView({recencyItems:0,recencyAttention:0,recordAttention:1}).title,"1 item needs attention");
});

test("the dashboard reads flights only for a pilot with a passenger class",async()=>{
  let reads=0;const load=async()=>{reads+=1;return[flight()]};
  assert.deepEqual(await loadPassengerRecency({privileges:classRatingPrivileges(["SPL"],[],today),qualifications:[],asOf:today},load),[]);
  assert.equal(reads,0);
  const rows=await loadPassengerRecency({privileges:classRatingPrivileges(["LAPL(A)"],[],today),qualifications:[],asOf:today},load);
  assert.deepEqual([reads,rows.map(row=>row.status)],[1,["CURRENT"]]);
});

// Pending the owner's regulatory check: whether ULL landings may count towards SEP under FCL.060 is
// with the authority. Until it is answered the present behaviour stays, and a change must be deliberate.
test("PENDING REGULATORY CHECK: certified ULL movements count towards SEP passenger recency",()=>{
  const ull=flight({evidence:"ULL",aircraftClass:"ULL"});
  assert.equal(evaluatePassengerCurrencyMode([ull],"SEP",false,today,"day").status,"current");
  assert.equal(evaluatePassengerCurrencyMode([ull],"TMG",false,today,"day").status,"not-current");
  assert.equal(evaluatePassengerCurrencyMode([{...ull,partFclCreditClass:"TMG"}],"TMG",false,today,"day").status,"current");
  assert.equal(evaluatePassengerCurrencyMode([{...ull,partFclCreditFrom:"2026-11-21"}],"SEP",false,today,"day").status,"not-current");
});

test("the application rejects a purpose function that does not know every code",()=>{
  const body=FLIGHT_PURPOSES.map(item=>`'${item.code}'`).join(",");
  assert.doesNotThrow(()=>assertFlightPurposeSchema(PURPOSE_MIGRATION_NAME,body));
  for(const {code} of FLIGHT_PURPOSES)assert.throws(()=>assertFlightPurposeSchema(PURPOSE_MIGRATION_NAME,body.replace(`'${code}'`,"''")),new RegExp(code));
  assert.throws(()=>assertFlightPurposeSchema("something else",body));
});
