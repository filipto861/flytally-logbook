import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { before,test } from "node:test";
import { actAs,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { renderComponent,renderPage } from "./render-page.ts";

// Every screen that adds up flight time shows the same total for the same flights. The fixture has
// each role once per kind of record, so a screen that counts one role differently cannot pass.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9002;
const COUNTED=["PIC","SOLO","DUAL","CO-PILOT","CRUISE-RELIEF CO-PILOT","SPIC","PICUS","INSTRUCTOR","EXAMINER"],AUXILIARY=["SAFETY PILOT","PAX","OBSERVER"];
const PIC_ROLES=["PIC","SOLO","SPIC","PICUS","INSTRUCTOR","EXAMINER"];
// kind: BLOCK, AIR and the time that counts
const KINDS=[
  {evidence:"EASA",category:"AEROPLANE",class:"SEP",registration:"OK-TSEP",off:"10:00",takeoff:"10:07",landing:"10:58",on:"11:05",logged:65},
  {evidence:"ULL",category:"ULL",class:"ULL",registration:"OK-TULL",off:"12:00",takeoff:"12:05",landing:"12:35",on:"12:41",logged:41},
  {evidence:"EASA",category:"SAILPLANE",class:"GLIDER",registration:"OK-TGLI",off:"14:00",takeoff:"14:10",landing:"14:39",on:"14:50",logged:29},
  // No block times: the AIR time counts. No take-off and landing: BLOCK is the fallback.
  {evidence:"EASA",category:"SAILPLANE",class:"GLIDER",registration:"OK-TGLA",off:"",takeoff:"15:00",landing:"15:17",on:"",logged:17},
  {evidence:"EASA",category:"BALLOON",class:"BALLOON",registration:"OK-TBAL",off:"16:00",takeoff:"",landing:"",on:"16:53",logged:53},
];

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
const sum=(values:number[])=>values.reduce((total,value)=>total+value,0);
const perRole=sum(KINDS.map(kind=>kind.logged));
// Each record exists as a draft and as a certified flight, with two landings: a day and a night one, or
// (drafts, as in old imports) only the undivided `starts` count.
const EXPECTED={flights:COUNTED.length*KINDS.length*2,minutes:perRole*COUNTED.length*2,pic:perRole*PIC_ROLES.length*2,landings:COUNTED.length*KINDS.length*4};
const hm=(minutes:number)=>`${Math.floor(minutes/60)}:${String(minutes%60).padStart(2,"0")}`;
const fromHm=(value:string)=>{const [hours,minutes]=value.split(":").map(Number);return hours*60+(minutes||0)};

type List=(userId:number,filters:Record<string,unknown>)=>Promise<{total:number;summary:Record<string,number>}>;
let list:List,dashboard:(userId:number,period:string)=>Promise<{total:{minutes:number;flights:number;landings:number};safetyMinutes:number;safetyFlights:number}>;
let insights:(userId:number,period:string,category?:string)=>Promise<{summary:Record<string,number>}>;
let exportFlights:(request:Request)=>Promise<Response>;

before(async()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
  const rows:string[]=[];
  let day=0;
  for(const role of [...COUNTED,...AUXILIARY])for(const kind of KINDS)for(const certified of [false,true]){
    const date=new Date(Date.UTC(2025,0,1+day++)).toISOString().slice(0,10);
    rows.push(`(${PILOT},'${date}','${kind.evidence}','${kind.category}','${kind.registration}','${kind.class}','${kind.off}','${kind.takeoff}','${kind.landing}','${kind.on}','${role}',2,${certified?"1,1":"0,0"},${certified?"NOW(),'synthetic'":"NULL,''"})`);
  }
  psql(`DELETE FROM flights WHERE user_id=${PILOT};
    INSERT INTO flights(user_id,date,evidence,regulatory_category,registration,aircraft_class,off_block,takeoff,landing,on_block,role,starts,landings_day,landings_night,certified_at,certification_hash) VALUES ${rows.join(",")};
    INSERT INTO fstd_sessions(user_id,session_date,device_type,total_minutes) VALUES(${PILOT},'2025-03-01','FNPT II',90);`);
  ({getFlightsPageFast:list}=await importServerModule<{getFlightsPageFast:List}>("lib/data/flights-fast.ts"));
  ({getDashboardOverviewData:dashboard}=await importServerModule<{getDashboardOverviewData:typeof dashboard}>("lib/data/dashboard.ts"));
  ({getPilotInsightsData:insights}=await importServerModule<{getPilotInsightsData:typeof insights}>("lib/data/pilot-insights.ts"));
  const session=`data:text/javascript,${encodeURIComponent(`export const getSession=async()=>({userId:${PILOT},role:"user",exp:9999999999,sessionId:"synthetic"});`)}`;
  registerHooks({resolve:(specifier,context,next)=>specifier==="@/lib/auth/session"?{url:session,shortCircuit:true}:next(specifier,context)});
  ({GET:exportFlights}=await importServerModule<{GET:typeof exportFlights}>("app/api/export/route.ts"));
  actAs(PILOT);
});

const exported=async(query:string)=>{const response=await exportFlights(new Request(`https://fly-tally.com/api/export?${query}`));assert.equal(response.status,200);return response.text()};
const csvLogged=async(query="")=>{
  const [head,...lines]=(await exported(`format=csv&auxiliary=include${query}`)).replace(/^\ufeff/,"").split("\n"),index=head.split(";").indexOf("logged_time");
  return sum(lines.map(line=>fromHm(line.split(";")[index].replaceAll('"',""))));
};
/** The last "TOTAL TIME" row of the FCL pages plus the last running total of each category page. */
const printed=async(params:Record<string,string>={})=>{
  const html=await renderPage("app/(protected)/print/page.tsx",{auxiliary:"include",...params}),last=(values:string[])=>values.at(-1)??"0:00";
  const fcl=last([...html.matchAll(/TOTAL TIME[^<]*<\/td>(?:<td[^>]*>[^<]*<\/td>){3}<td[^>]*>([^<]*)<\/td>/g)].map(match=>match[1]));
  const neutral=html.split("<h1>").slice(1).filter(page=>/^(SAILPLANE|BALLOON|OTHER)/.test(page)).map(page=>({title:page.slice(0,page.indexOf("<")),total:/RUNNING[^·]*· (\d+:\d\d)/.exec(page)?.[1]??"0:00"}));
  const row=[...html.matchAll(/TOTAL TIME[^<]*<\/td>(.*?)<\/tr>/g)].at(-1)?.[1]??"",cells=[...row.matchAll(/<td[^>]*>([^<]*)/g)].map(match=>Number(match[1])||0);
  const landings=cells.slice(5,7),neutralLandings=html.split("<h1>").slice(1).flatMap(page=>/^(SAILPLANE|BALLOON|OTHER)/.test(page)?[Number(/(\d+) landings/.exec(page)?.[1])||0]:[]);
  return{html,landings:sum([...landings,...neutralLandings]),minutes:fromHm(fcl)+sum([...new Map(neutral.map(item=>[item.title,item.total])).values()].map(fromHm))};
};

test("list, statistics, dashboard, print, CSV and spreadsheet show one logged flight time",{skip:!enabled},async()=>{
  const page=await list(PILOT,{}),statistics=(await insights(PILOT,"all")).summary,overview=await dashboard(PILOT,"all");
  assert.deepEqual([page.summary.flights,page.summary.loggedMinutes,page.summary.picMinutes,page.summary.landings],[EXPECTED.flights,EXPECTED.minutes,EXPECTED.pic,EXPECTED.landings],"flight list");
  assert.deepEqual([statistics.flights,statistics.minutes,statistics.picMinutes,statistics.dayLandings+statistics.nightLandings],[EXPECTED.flights,EXPECTED.minutes,EXPECTED.pic,EXPECTED.landings],"statistics");
  // The dashboard total deliberately includes Safety Pilot time and names it on the screen.
  assert.ok(overview.safetyMinutes>0);
  assert.deepEqual([overview.total.flights-overview.safetyFlights,overview.total.minutes-overview.safetyMinutes,overview.total.landings],[EXPECTED.flights,EXPECTED.minutes,EXPECTED.landings],"dashboard");
  const print=await printed();
  assert.deepEqual([print.minutes,print.landings],[EXPECTED.minutes,EXPECTED.landings],"print");
  assert.equal(await csvLogged(),EXPECTED.minutes,"CSV");
  const sheet=await exported("format=xls&auxiliary=include"),metric=(name:string)=>new RegExp(`>${name}</Data></Cell><Cell[^>]*><Data[^>]*>([^<]*)<`).exec(sheet)?.[1];
  assert.deepEqual([metric("Flights"),metric("Logged time"),metric("Landings")],[String(EXPECTED.flights),hm(EXPECTED.minutes),String(EXPECTED.landings)],"spreadsheet summary");
  const without=await exported("format=xls");
  assert.equal(new RegExp(">Logged time</Data></Cell><Cell[^>]*><Data[^>]*>([^<]*)<").exec(without)?.[1],hm(EXPECTED.minutes),"the auxiliary choice never changes a total");
});

test("aircraft flown counts the same flights and time",{skip:!enabled},async()=>{
  const html=await renderComponent("components/aircraft-qualifications-section.tsx","AircraftQualificationsSection",{userId:PILOT}),flown=html.slice(html.indexOf("Aircraft flown"));
  const rows=[...flown.matchAll(/· (\d+) flights? · (\d+:\d\d)/g)];
  assert.deepEqual([sum(rows.map(row=>Number(row[1]))),sum(rows.map(row=>fromHm(row[2])))],[EXPECTED.flights,EXPECTED.minutes]);
});

test("the totals agree inside every category as well",{skip:!enabled},async()=>{
  for(const category of ["AEROPLANE","ULL","SAILPLANE","BALLOON"]){
    const expected=sum(KINDS.filter(kind=>kind.category===category).map(kind=>kind.logged))*COUNTED.length*2;
    assert.equal((await list(PILOT,{category})).summary.loggedMinutes,expected,`${category} list`);
    assert.equal((await insights(PILOT,"all",category)).summary.minutes,expected,`${category} statistics`);
    assert.equal((await printed({category})).minutes,expected,`${category} print`);
    assert.equal(await csvLogged(`&category=${category}`),expected,`${category} CSV`);
  }
});

test("the list shows auxiliary records and says that its totals leave them out",{skip:!enabled},async()=>{
  const all=await list(PILOT,{}),records=(COUNTED.length+AUXILIARY.length)*KINDS.length*2;
  assert.deepEqual([all.total,all.summary.auxiliaryFlights,all.summary.auxiliaryMinutes],[records,AUXILIARY.length*KINDS.length*2,perRole*AUXILIARY.length*2]);
  const html=await renderPage("app/(protected)/flights/page.tsx");
  assert.match(html,new RegExp(`<h2>${records} records</h2>`));
  assert.match(html,new RegExp(`${all.summary.auxiliaryFlights} Safety Pilot, passenger or observer records \\(${hm(all.summary.auxiliaryMinutes)}\\) are listed but not counted`));
  for(const role of AUXILIARY)assert.deepEqual((({flights,loggedMinutes,picMinutes,landings})=>[flights,loggedMinutes,picMinutes,landings])((await list(PILOT,{role})).summary),[0,0,0,0],role);
  assert.doesNotMatch(await renderPage("app/(protected)/flights/page.tsx",{role:"PIC"}),/not counted/);
});

test("a printed date range is an extract; a full print is not",{skip:!enabled},async()=>{
  const full=await renderPage("app/(protected)/print/page.tsx"),extract=await renderPage("app/(protected)/print/page.tsx",{from:"2025-01-01",to:"2025-01-10"});
  assert.match(full,/<h1>PILOT LOGBOOK<\/h1>/);
  assert.doesNotMatch(full,/Not the complete logbook/);
  const pages=extract.split("<h1>").slice(1);
  assert.ok(pages.length>=3,"powered, sailplane and balloon pages");
  for(const page of pages){
    assert.match(page.slice(0,page.indexOf("</h1>")),/EXTRACT/);
    assert.match(page,/Not the complete logbook\. Only records dated from 01\/01\/2025 to 10\/01\/2025 are included, and every total covers only these records\./);
    assert.match(page,/no earlier totals are brought forward/);
  }
  assert.doesNotMatch(pages.join(""),/Complete logbook/);
});

test("every uncertified row is printed with DRAFT and long remarks continue in full",{skip:!enabled},async()=>{
  const note="Crosswind circuits, one go-around after a gust on short final. ".repeat(14).trim();
  psql(`UPDATE flights SET note='${note}' WHERE user_id=${PILOT} AND certified_at IS NULL AND role='PIC'`);
  const {html}=await printed(),drafts=Number(psql(`SELECT (SELECT COUNT(*) FROM flights WHERE user_id=${PILOT} AND certified_at IS NULL)+(SELECT COUNT(*) FROM fstd_sessions WHERE user_id=${PILOT} AND certified_at IS NULL)`));
  assert.equal([...html.matchAll(/data-print-marker="">DRAFT</g)].length,drafts);
  assert.equal(html.split(note).length-1,KINDS.length,"the full text is printed once for each shortened row");
  assert.equal([...html.matchAll(/continued below \[/g)].length,KINDS.length);
});

test("sheets of continued remarks name the holder and the printed period",{skip:!enabled},async()=>{
  const holder=psql(`SELECT display_name FROM users WHERE id=${PILOT}`),heads=(html:string)=>[...html.matchAll(/data-print-continued="">.*?<thead>(.*?)<\/thead>/g)].map(match=>match[1]);
  const full=heads((await printed()).html),extract=heads(await renderPage("app/(protected)/print/page.tsx",{from:"2025-01-01",to:"2025-01-31"}));
  assert.ok(full.length&&extract.length);
  for(const head of [...full,...extract])assert.ok(head.includes(`Holder: ${holder}`),head);
  for(const head of extract)assert.match(head,/EXTRACT · Not the complete logbook\. Only records dated from 01\/01\/2025 to 31\/01\/2025/);
  for(const head of full)assert.doesNotMatch(head,/EXTRACT/);
});

test("same-day flights without block times are printed in take-off order",{skip:!enabled},async()=>{
  psql(`INSERT INTO flights(user_id,date,evidence,regulatory_category,registration,aircraft_class,off_block,takeoff,landing,on_block,role,note) VALUES
    (${PILOT},'2031-01-01','EASA','SAILPLANE','OK-ORD','GLIDER','','15:00','15:20','','PIC','third'),(${PILOT},'2031-01-01','EASA','SAILPLANE','OK-ORD','GLIDER','','09:00','09:20','','PIC','first'),
    (${PILOT},'2031-01-01','EASA','SAILPLANE','OK-ORD','GLIDER','12:00','','','12:20','PIC','second'),
    (${PILOT},'2031-01-02','ULL','ULL','OK-ORU','ULL','','15:00','15:20','','PIC','third'),(${PILOT},'2031-01-02','ULL','ULL','OK-ORU','ULL','','09:00','09:20','','PIC','first')`);
  const html=await renderPage("app/(protected)/print/page.tsx",{from:"2031-01-01",to:"2031-01-02"});
  assert.deepEqual([...html.matchAll(/remarksText">(first|second|third)</g)].map(match=>match[1]),["first","third","first","second","third"]);
});
