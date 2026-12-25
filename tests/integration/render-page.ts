// Renders a real server page (app/**/page.tsx) to HTML inside an integration test, with the
// signed-in pilot from actAs(). CSS modules become their class names and next/link a plain link.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath,pathToFileURL } from "node:url";
import path from "node:path";
import { createElement,type ComponentType } from "react";
import { prerenderToNodeStream } from "react-dom/static";
import ts from "typescript";
import { useServerModules } from "./server-modules.ts";

const root=path.resolve(import.meta.dirname,"../..");
const js=(source:string)=>`data:text/javascript,${encodeURIComponent(source)}`;
const LINK=js(`import {createElement} from ${JSON.stringify(import.meta.resolve("react"))};export default ({prefetch,...props})=>createElement("a",props)`);
// Client-only parts that the browser loads later.
const DYNAMIC=js("export default ()=>()=>null");
const CSS=js("export default new Proxy({},{get:(_target,name)=>String(name)})");
let hooked=false;

/** Lets a test process import .tsx modules. The render functions do this by themselves. */
export function useComponentModules(){
  if(hooked)return;
  hooked=true;
  useServerModules();
  registerHooks({
    resolve(specifier,context,next){
      if(specifier==="next/link")return{url:LINK,shortCircuit:true};
      if(specifier==="next/dynamic")return{url:DYNAMIC,shortCircuit:true};
      if(specifier==="next/server")return next("next/server.js",context);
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

/** Renders one exported server component with its real data. */
export async function renderComponent(file:string,name:string,props:Record<string,unknown>):Promise<string>{
  process.env.FLYTALLY_LOCAL_POSTGRES="1";
  useComponentModules();
  const component=(await import(pathToFileURL(path.join(root,file)).href))[name] as ComponentType<Record<string,unknown>>;
  let failure:unknown;
  const {prelude}=await prerenderToNodeStream(createElement(component,props),{onError(error){failure??=error}});
  let html="";
  for await(const chunk of prelude)html+=chunk;
  if(failure)throw failure;
  // The markers React leaves for hydration are not content.
  return html.replace(/<!--.*?-->/g,"");
}

export function renderPage(file:string,searchParams:Record<string,string>={},params:Record<string,string>={}):Promise<string>{
  return renderComponent(file,"default",{params:Promise.resolve(params),searchParams:Promise.resolve(searchParams)});
}
