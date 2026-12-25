const UTC_TIME=/^([01]\d|2[0-3]):[0-5]\d$/;

/** The only values the form submits and the server accepts: a complete 24-hour HH:MM, otherwise empty. */
export function completeUtcTime(text:string){return UTC_TIME.test(text)?text:""}

/** Text to show while the pilot types. Four digits get their colon, because numeric phone keypads have none. */
export function typedUtcTime(raw:string){
  const text=raw.trim().replace(/[.,\s]/g,":").replace(/[^\d:]/g,"");
  return /^\d{4}$/.test(text)?`${text.slice(0,2)}:${text.slice(2)}`:text.slice(0,5);
}

/**
 * Leaving the field turns 0930, 930, 9:30 and 09.30 into 09:30. Anything that is not a time of day
 * stays as typed, so the pilot sees what has to be corrected.
 */
export function finishedUtcTime(raw:string){
  const text=typedUtcTime(raw),match=/^(\d{1,2}):?(\d{2})$/.exec(text);
  return match&&completeUtcTime(`${match[1].padStart(2,"0")}:${match[2]}`)||text;
}

export function utcTimeError(text:string,label:string){
  return text&&!completeUtcTime(text)?`${label} must be a 24-hour UTC time, for example 09:30.`:undefined;
}
