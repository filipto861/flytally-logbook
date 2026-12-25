export const LANDINGS_REQUIRED="Enter the number of landings before certifying this flight. Enter 0 if there were none.";
export const LANDINGS_REQUIRED_STORED="No landings are recorded. Enter the number in Logbook data (0 if there were none), then use Save & certify.";

const entered=(value:unknown)=>String(value??"").trim()!=="";

/** Whether the submitted form states a landing count. A blank field is not a count of zero. */
export function landingsEntered(form:FormData){
  return["landingsDay","landingsNight","starts"].some(name=>entered(form.get(name)));
}

/**
 * The landing columns are NOT NULL, so a stored zero can also mean "not entered yet". It may only be
 * certified together with a submission in which the pilot entered the zero.
 */
export function landingsUnconfirmed(row:Record<string,unknown>,confirmed:boolean){
  return!confirmed&&(Number(row.landings_day)||0)+(Number(row.landings_night)||0)===0;
}
