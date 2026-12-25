import { formatDateOnly } from "./display-format.ts";
import { logbookOutputCategoryLabel,logbookPrintScopeLabel,type LogbookOutputCategory,type LogbookPrintScope } from "./logbook-print.ts";
import type { OutputDateRange } from "./output-range.ts";

export type PrintCoverage={
  /** A date range was selected, so the pages are not the whole logbook. */
  extract:boolean;
  title:string;
  selection:string;
  statement:string;
  previousLabel:string;
  totalLabel:string;
};

/**
 * What a printed page covers. FlyTally does not compute totals brought forward from before the range,
 * so an extract says that they are missing instead of looking like a complete logbook.
 */
export function printCoverage(range:Pick<OutputDateRange,"from"|"to">,scope:LogbookPrintScope,category:LogbookOutputCategory):PrintCoverage{
  const from=range.from?formatDateOnly(range.from):"",to=range.to?formatDateOnly(range.to):"",extract=Boolean(from||to);
  const whole=!extract&&scope==="all"&&category==="all",selection=`${scope==="all"&&!whole?"ULL, EASA and other logbooks":logbookPrintScopeLabel(scope)} · ${logbookOutputCategoryLabel(category)}`;
  if(!extract)return{extract,title:"PILOT LOGBOOK",selection,statement:"",previousLabel:"TOTAL FROM PREVIOUS PAGES",totalLabel:"TOTAL TIME"};
  const period=from&&to?(from===to?`on ${from}`:`from ${from} to ${to}`):from?`from ${from}`:`up to ${to}`;
  const missing=[from?`before ${from}`:"",to?`after ${to}`:""].filter(Boolean).join(" or ");
  return{
    extract,title:"PILOT LOGBOOK EXTRACT",selection,
    statement:`Not the complete logbook. Only records dated ${period} are included, and every total covers only these records. Time ${missing} is not included${from?" and no earlier totals are brought forward":""}.`,
    previousLabel:"TOTAL FROM PREVIOUS PAGES OF THIS EXTRACT",totalLabel:"TOTAL TIME OF THIS EXTRACT",
  };
}
