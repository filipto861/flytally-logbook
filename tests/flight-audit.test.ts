import test from "node:test";
import assert from "node:assert/strict";
import { flightAuditChanges } from "../lib/flight-audit.ts";

test("audit exposes only changed logbook fields",()=>{
  const changes=flightAuditChanges(
    {id:12,user_id:3,registration:"OK-BID",departure:"LKSZ",arrival:"LKRO",starts:1},
    {id:12,user_id:3,registration:"OK-BID",departure:"LKSZ",arrival:"LKLT",starts:2},
  );
  assert.deepEqual(changes.map(change=>change.field),["arrival","starts"]);
  assert.deepEqual(changes.find(change=>change.field==="arrival"),{field:"arrival",label:"Arrival",before:"LKRO",after:"LKLT"});
});

test("audit formats locking and empty values for humans",()=>{
  const changes=flightAuditChanges({locked_at:null,note:""},{locked_at:"2026-08-22T10:00:00Z",note:"Checked"});
  assert.deepEqual(changes,[
    {field:"note",label:"Notes",before:"—",after:"Checked"},
    {field:"locked_at",label:"Lock status",before:"Unlocked",after:"Locked"},
  ]);
});

test("audit creation contains all populated visible fields",()=>{
  const changes=flightAuditChanges(null,{date:"2026-08-22",registration:"OK-BID",departure:"LKSZ",arrival:"LKRO"});
  assert.ok(changes.some(change=>change.field==="date"&&change.after==="2026-08-22"));
  assert.ok(changes.some(change=>change.field==="registration"&&change.after==="OK-BID"));
  assert.equal(changes.some(change=>change.field==="user_id"),false);
});

test("audit shows the hourly rate in the currency recorded with it and never assumes one",()=>{
  const rate=(row:Record<string,unknown>)=>flightAuditChanges(null,row).find(change=>change.field==="price_per_hour")?.after;
  assert.equal(rate({price_per_hour:1250,price_currency_code:"EUR"}),"1,250 EUR/h");
  assert.equal(rate({price_per_hour:"4200",price_currency_code:"CZK"}),"4,200 CZK/h");
  for(const unrecorded of [undefined,null,""])assert.equal(rate({price_per_hour:1250,price_currency_code:unrecorded}),"1,250/h");
  assert.equal(rate({price_per_hour:null,price_currency_code:"EUR"}),undefined);
  // The same amount in another currency is a change of the rate.
  assert.deepEqual(flightAuditChanges({price_per_hour:200,price_currency_code:"EUR"},{price_per_hour:200,price_currency_code:"USD"}),
    [{field:"price_per_hour",label:"Hourly rate",before:"200 EUR/h",after:"200 USD/h"}]);
});
