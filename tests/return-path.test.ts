import assert from "node:assert/strict";
import test from "node:test";
import { safeLocalReturnTo } from "../lib/auth/return-to.ts";

const accepted=[
  "/","/dashboard","/flights/12?tab=logbook&saved=1#notes",
  "/api/auth/training/start?next=%2Faircraft%2Flearjet-35-36%2Fprogress",
  "/search?q=a%20b&next=https%3A%2F%2Felsewhere.example","/a//b",
];
const rejected:unknown[]=[
  undefined,null,42,["/dashboard"],"","   ","dashboard","?a=1","#a",".","..",
  "//x","///x","////x","/\\x","\\x","\\\\x","/\\/x","//\\x",
  "/.//x","/..//x","/./..//x","/a/..//x","/a/../..//x","/%2e//x","/%2E%2e//x","/.%2e//x","/.//elsewhere.example/x",
  "/./\\x","/..\\/x","/a\\b","/a?b=\\c",
  "/%2f/x","/%2Fx","/%5cx","/%5Cx","/a/%2f%2fx","/%09/x","/%00x",
  "/\t/x","/\n/x","/\r/x","\t//x","/\u0000x","/x\u007f","/x\u0085","/a\r\nb",
  " //x"," /x","\u00a0//x",
  "https://elsewhere.example/x","HTTPS://elsewhere.example","https:/x","https:x","javascript:alert(1)","data:text/html,x",
  "https://flytally.local/x","//flytally.local/x","http://[",
  `/${"a".repeat(5000)}`,
];

test("accepted return paths are kept as they are",()=>{
  for(const value of accepted)assert.equal(safeLocalReturnTo(value),value);
});
test("anything that is not plainly a path in this app falls back to the default",()=>{
  for(const value of rejected){
    assert.equal(safeLocalReturnTo(value),"/dashboard",JSON.stringify(value));
    assert.equal(safeLocalReturnTo(value,"/"),"/",JSON.stringify(value));
  }
});
test("a returned path resolves to the same origin and does not change when checked again",()=>{
  const parts=["/","//","\\",".","..","%2e","%2f","%5c","\t","\n"," ","x","@","?","#",":","elsewhere.example"];
  for(const a of parts)for(const b of parts)for(const c of parts)for(const d of parts){
    const result=safeLocalReturnTo(`/${a}${b}${c}${d}`);
    assert.match(result,/^\/(?![\\/])/);
    assert.doesNotMatch(result,/[\\\u0000-\u001f\u007f-\u009f]/);
    assert.equal(new URL(result,"https://app.example").origin,"https://app.example");
    assert.equal(safeLocalReturnTo(result),result);
  }
});
