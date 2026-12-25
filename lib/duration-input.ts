/** Attributes shared by every H:MM input. inputMode "text" because numeric phone keypads have no colon. */
export const DURATION_INPUT_PROPS={
  inputMode:"text",
  autoComplete:"off",
  pattern:"[0-9]{1,2}:[0-5][0-9]",
  title:"Use H:MM, for example 1:30",
} as const;

export type ParsedDuration={minutes:number;error?:undefined}|{minutes?:undefined;error:string};

/**
 * Strict parser for a duration typed by the pilot. Empty means "not entered" and gives 0.
 * Only H:MM or HH:MM up to 24:00 is accepted. Anything else is an error that names the field:
 * "130" or "1.5" could mean several things, so FlyTally never guesses.
 * Do not use it to read stored values; those are integer minutes.
 */
export function parseDurationInput(value:unknown,label:string):ParsedDuration{
  const raw=String(value??"").trim();
  if(!raw)return{minutes:0};
  const match=/^(\d{1,2}):([0-5]\d)$/.exec(raw);
  if(!match)return{error:`${label} “${raw.slice(0,20)}” is not valid. Use H:MM, for example 1:30.`};
  const minutes=Number(match[1])*60+Number(match[2]);
  return minutes>24*60?{error:`${label} cannot exceed 24 hours.`}:{minutes};
}
