import type { DraftField } from "@/lib/form-draft";

/** One line about a kept flight entry, for example "OK-ABC · 2026-06-01 · LKLT → LKPR". */
export function describeFlight(fields:DraftField[]){
  const value=(name:string)=>fields.find(field=>field.name===name||field.name===`part_0_${name}`)?.value.trim()??"",departure=value("departure"),arrival=value("arrival");
  return[value("registration"),value("date"),departure||arrival?`${departure||"?"} → ${arrival||"?"}`:""].filter(Boolean).join(" · ");
}
