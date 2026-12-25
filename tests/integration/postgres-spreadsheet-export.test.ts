import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { before,test } from "node:test";
import { bootstrapProductionSchema,importServerModule } from "./server-modules.ts";

// Behavioural test of the spreadsheet exports: it calls the real GET handlers on the full
// production-like schema. Only the session lookup is replaced, because it needs request cookies.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001,OTHER=9002;
type Handler=(request:Request)=>Promise<Response>;
let logbook:Handler,professional:Handler;

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
}

/** Parses the quoted, semicolon-separated output (no line breaks inside the fixture cells). */
function parseCsv(csv:string){
  const [head,...lines]=csv.replace(/^\ufeff/,"").split("\n"),columns=head.split(";");
  return lines.map(line=>{
    const cells=[...line.matchAll(/"((?:[^"]|"")*)"(?:;|$)/g)].map(match=>match[1].replaceAll('""','"'));
    assert.equal(cells.length,columns.length);
    return Object.fromEntries(columns.map((column,index)=>[column,cells[index]]));
  });
}
async function body(handler:Handler,path:string){
  const response=await handler(new Request(`https://fly-tally.com${path}`));
  assert.equal(response.status,200);
  return response.text();
}

before(async()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
  psql(`
    DELETE FROM flights WHERE user_id=${PILOT} AND certified_at IS NULL;
    INSERT INTO flights(user_id,date,evidence,registration,aircraft_class,off_block,on_block,role,task,note,price_per_hour,price_currency_code,price_currency_minor_units,price_per_hour_decimal) VALUES
      (${PILOT},'2031-01-01','EASA','OK-CZK','SEP','10:00','11:05','PIC','=1+1','@note',3700,'CZK',2,3700),
      (${PILOT},'2031-01-02','EASA','OK-EUR','SEP','10:00','11:00','PIC','+1','-1',120.5,'EUR',2,120.50),
      (${PILOT},'2031-01-03','EASA','OK-NONE','SEP','10:00','11:00','PIC','Local flight','plain',0,NULL,NULL,NULL),
      (${PILOT},'2031-01-04','EASA','OK-OLD','SEP','10:00','11:00','PIC','Local flight','plain',2900,NULL,NULL,NULL),
      (${OTHER},'2031-01-01','EASA','OK-OTHER','SEP','10:00','11:00','PIC','x','x',1,'EUR',2,1);
    INSERT INTO flights(user_id,date,evidence,regulatory_category,registration,aircraft_type,aircraft_class,off_block,on_block,role,pic_minutes,operator_name,operation_type,certified_at,certification_hash)
      VALUES(${PILOT},'2031-02-01','EASA','AEROPLANE','OK-PRO','=2+2','SEP','10:00','11:00','PIC',60,'@operator','SP',NOW(),'synthetic');
  `);
  const session=`data:text/javascript,${encodeURIComponent(`export const getSession=async()=>({userId:${PILOT},role:"user",exp:9999999999,sessionId:"synthetic"});`)}`;
  await importServerModule("lib/db.ts");
  registerHooks({resolve:(specifier,context,next)=>specifier==="@/lib/auth/session"?{url:session,shortCircuit:true}:next(specifier,context)});
  logbook=(await importServerModule<{GET:Handler}>("app/api/export/route.ts")).GET;
  professional=(await importServerModule<{GET:Handler}>("app/api/export/professional/route.ts")).GET;
});

const range="from=2031-01-01&to=2031-01-31";
const flights=async()=>new Map(parseCsv(await body(logbook,`/api/export?format=csv&${range}`)).map(row=>[row.registration,row]));

test("logbook CSV writes text fields as text and leaves dates and times alone",{skip:!enabled},async()=>{
  const rows=await flights(),row=rows.get("OK-CZK")!;
  assert.equal(rows.size,4,"only the signed-in pilot's flights");
  assert.equal(row.task,"'=1+1");
  assert.equal(row.note,"'@note");
  assert.equal(rows.get("OK-EUR")!.task,"'+1");
  assert.equal(rows.get("OK-EUR")!.note,"'-1");
  assert.equal(row.date,"2031-01-01");
  assert.equal(row.off_block,"10:00");
  assert.equal(row.block_time,"1:05");
  assert.equal(row.record_revision,"1");
});

test("logbook CSV pairs each rate with its recorded currency and leaves unknown rates blank",{skip:!enabled},async()=>{
  const csv=await body(logbook,`/api/export?format=csv&${range}`),columns=csv.replace(/^\ufeff/,"").split("\n")[0].split(";");
  assert.equal(columns.indexOf("price_currency_code"),columns.indexOf("price_per_hour")+1);
  const rows=await flights(),pair=(registration:string)=>[rows.get(registration)!.price_per_hour,rows.get(registration)!.price_currency_code];
  assert.deepEqual(pair("OK-CZK"),["3700","CZK"]);
  assert.equal(Number(pair("OK-EUR")[0]),120.5);
  assert.equal(pair("OK-EUR")[1],"EUR");
  assert.deepEqual(pair("OK-NONE"),["",""]);
  assert.deepEqual(pair("OK-OLD"),["2900",""],"an older amount keeps its unknown currency visible");
});

test("workbook exports declare every cell as a string and keep the original text",{skip:!enabled},async()=>{
  for(const [handler,path,expected] of [[logbook,`/api/export?format=xls&${range}`,"=1+1"],[professional,"/api/export/professional?format=xls","=2+2"]] as const){
    const xls=await body(handler,path);
    assert.ok(xls.includes(`<Data ss:Type="String">${expected}</Data>`),path);
    assert.doesNotMatch(xls,/ss:Formula/);
    assert.deepEqual([...new Set([...xls.matchAll(/ss:Type="([^"]+)"/g)].map(match=>match[1]))],["String"]);
  }
});

test("professional CSV writes operator and aircraft names as text",{skip:!enabled},async()=>{
  const rows=parseCsv(await body(professional,"/api/export/professional?format=csv")),names=rows.map(row=>row.name);
  assert.ok(names.some(name=>name.toUpperCase()==="'@OPERATOR"),names.join("|"));
  assert.ok(names.includes("'=2+2"),names.join("|"));
  assert.ok(names.every(name=>!/^[=+\-@]/.test(name)));
  assert.match(rows[0].certified_time,/^\d+:\d{2}$/);
});
