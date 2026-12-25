// Renders a real server page (app/**/page.tsx) to HTML inside an integration test, with the
// signed-in pilot from actAs(). CSS modules become their class names and next/link a plain link.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath,pathToFileURL } from "node:url";
import path from "node:path";
import { createElement,Suspense,type ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { Writable } from "node:stream";
import ts from "typescript";
import { useServerModules } from "./server-modules.ts";

const root=path.resolve(import.meta.dirname,"../..");
const js=(source:string)=>`data:text/javascript,${encodeURIComponent(source)}`;
const LINK=js(`import {createElement} from ${JSON.stringify(import.meta.resolve("react"))};export default ({prefetch,...props})=>createElement("a",props)`);
const CSS=js("export default new Proxy({},{get:(_target,name)=>String(name)})");
let hooked=false;

/** Lets a test process import .tsx modules. renderPage() does this by itself. */
export function useComponentModules(){
  if(hooked)return;
  hooked=true;
  useServerModules();
  registerHooks({
    resolve(specifier,context,next){
      if(specifier==="next/link")return{url:LINK,shortCircuit:true};
      if(specifier.endsWith(".module.css"))return{url:CSS,shortCircuit:true};
      return next(specifier,context);
    },
    load(url,context,next){
      if(!url.endsWith(".tsx"))return next(url,context);
      const compilerOptions={module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ESNext,jsx:ts.JsxEmit.ReactJSX};
      return{format:"module",source:ts.transpileModule(readFileSync(fileURLToPath(url),"utf8"),{compilerOptions}).outputText,shortCircuit:true};
    },
  });
}

/** Waits for async server components inside the page, which renderToStaticMarkup cannot do. */
function toHtml(node:ReactNode){
  return new Promise<string>((resolve,reject)=>{
    let html="";
    const sink=new Writable({write(chunk,_encoding,done){html+=String(chunk);done()},final(done){resolve(html);done()}});
    const stream=renderToPipeableStream(createElement(Suspense,{fallback:null},node),{onAllReady(){stream.pipe(sink)},onError:reject});
  });
}

export async function renderPage(file:string,searchParams:Record<string,string>={},params:Record<string,string>={}):Promise<string>{
  process.env.FLYTALLY_LOCAL_POSTGRES="1";
  useComponentModules();
  const page=(await import(pathToFileURL(path.join(root,file)).href)).default as (props:unknown)=>Promise<ReactNode>;
  return toHtml(await page({params:Promise.resolve(params),searchParams:Promise.resolve(searchParams)}));
}
