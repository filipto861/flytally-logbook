// Runs real server actions and route handlers outside Next.js. next/headers, next/navigation and
// next/cache are replaced by small in-memory versions that a test can steer and inspect. Unlike
// actAs() in server-modules.ts, the signed-in user comes from the real session behind the cookie.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { useServerModules } from "./server-modules.ts";

type RequestState={headers:Record<string,string>;cookies:Map<string,string>};
const holder=globalThis as typeof globalThis&{__testRequest?:RequestState};
const state:RequestState=holder.__testRequest??={headers:{},cookies:new Map()};

const stubs:Record<string,string>={
  "next/headers":`
    const state=globalThis.__testRequest;
    export const headers=async()=>new Headers(state.headers);
    export const cookies=async()=>({
      get:name=>state.cookies.has(name)?{name,value:state.cookies.get(name)}:undefined,
      set:(name,value)=>{state.cookies.set(name,value)},
      delete:name=>{state.cookies.delete(name)},
    });`,
  "next/navigation":`
    export class RedirectSignal extends Error{constructor(location){super("redirect:"+location);this.location=location}}
    export const redirect=location=>{throw new RedirectSignal(location)};`,
  "next/cache":"export const revalidatePath=()=>{};",
};

let hooked=false;
/** Call before importServerModule. Registered after the shared replacements, so these take precedence. */
export function useRequestStubs(){
  if(hooked)return;
  hooked=true;
  useServerModules();
  registerHooks({resolve(specifier,context,next){
    if(specifier in stubs)return{url:`data:text/javascript,${encodeURIComponent(stubs[specifier])}`,shortCircuit:true};
    if(specifier==="next/server")return next("next/server.js",context);
    if(specifier==="@/lib/auth/require-user")return next(new URL("../../lib/auth/require-user.ts",import.meta.url).href,context);
    return next(specifier,context);
  },load(url,context,next){
    // Some actions import a helper from a component file; Node.js does not read .tsx by itself.
    if(!url.endsWith(".tsx"))return next(url,context);
    const compilerOptions={module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ESNext,jsx:ts.JsxEmit.ReactJSX};
    return{format:"module",source:ts.transpileModule(readFileSync(fileURLToPath(url),"utf8"),{compilerOptions}).outputText,shortCircuit:true};
  }});
}

/** The next calls come from this address, with a fresh cookie jar unless one is kept. */
export function requestFrom(address:string,{keepCookies=false}:{keepCookies?:boolean}={}){
  state.headers={"x-forwarded-for":address,"user-agent":"integration-test"};
  if(!keepCookies)state.cookies.clear();
}

export type ActionOutcome<T>={redirect:string}|{state:T};
/** Runs a server action and reports either where it redirected or the state it returned. */
export async function runAction<T>(action:()=>Promise<T>):Promise<ActionOutcome<T>>{
  try{return{state:await action()}}
  catch(error){
    const location=(error as {location?:unknown}).location;
    if(typeof location==="string")return{redirect:location};
    throw error;
  }
}

export function form(values:Record<string,string>){
  const data=new FormData();
  for(const[key,value]of Object.entries(values))data.set(key,value);
  return data;
}
