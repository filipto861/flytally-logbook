import assert from "node:assert/strict";
import test from "node:test";
import { csvCell } from "../lib/csv-cell.ts";
import { recordedHourlyRate } from "../lib/currency-rate-snapshot.ts";

test("text cells never start with a character a spreadsheet evaluates",()=>{
  for(const start of ["=","+","-","@","\t","\r"])assert.equal(csvCell(`${start}1+1`),`"'${start}1+1"`,JSON.stringify(start));
});

test("ordinary text, dates and times are unchanged and quotes stay escaped",()=>{
  for(const value of ["","Local flight","2026-09-01","1:05","OK-ABC","A=B","—"])assert.equal(csvCell(value),`"${value}"`);
  assert.equal(csvCell('He said "go"; then left'),'"He said ""go""; then left"');
  assert.equal(csvCell('="x"'),`"'=""x"""`);
});

test("numeric columns keep signed numbers but do not trust other content",()=>{
  for(const value of ["-12.5","-3","0","3700"])assert.equal(csvCell(value,"number"),`"${value}"`);
  for(const value of ["-1+1","=1","+1","-","@a"])assert.equal(csvCell(value,"number"),`"'${value}"`);
  assert.equal(csvCell("-3"),`"'-3"`);
});

const rate=(price_per_hour:unknown,price_currency_code:unknown=null,price_currency_minor_units:unknown=null,price_per_hour_decimal:unknown=null)=>
  recordedHourlyRate({price_per_hour,price_currency_code,price_currency_minor_units,price_per_hour_decimal});

test("an output rate carries its recorded currency and exact amount",()=>{
  assert.deepEqual(rate("3700","CZK",2,"3700"),{amount:"3700",currency:"CZK"});
  assert.deepEqual(rate(120.5,"EUR",2,"120.50"),{amount:"120.50",currency:"EUR"});
  assert.deepEqual(rate("0","EUR",2,"0"),{amount:"0",currency:"EUR"},"a recorded zero is known");
});

test("an unknown rate is blank and an unknown currency is never assumed",()=>{
  for(const value of [null,undefined,"",0,"0","0.00",-5,"NaN"])assert.deepEqual(rate(value),{amount:"",currency:""},String(value));
  assert.deepEqual(rate("2900"),{amount:"2900",currency:""},"older amount without a recorded currency");
});

test("an incomplete or unsupported rate record is blank rather than guessed",()=>{
  assert.deepEqual(rate("100","CZK",null,"100"),{amount:"",currency:""});
  assert.deepEqual(rate("100","CZK",2,null),{amount:"",currency:""});
  assert.deepEqual(rate("100","CZK",3,"100"),{amount:"",currency:""});
  assert.deepEqual(rate("100","XAU",2,"100"),{amount:"",currency:""});
});
