const UTC_TIME=/^([01]\d|2[0-3]):[0-5]\d$/;

/** The same value a native time field would submit: a complete 24-hour HH:MM, otherwise empty. */
export function completeUtcTime(text:string){return UTC_TIME.test(text)?text:""}

/**
 * Text to show while the pilot types. Four digits get their colon, because numeric phone keypads
 * have none. Three digits are left alone: "130" could be 1:30 or the start of 13:0x.
 */
export function typedUtcTime(raw:string){
  const text=raw.replace(/[.,\s]/g,":").replace(/[^\d:]/g,"");
  return /^\d{4}$/.test(text)?`${text.slice(0,2)}:${text.slice(2)}`:text.slice(0,5);
}

/** Leaving the field completes the missing leading zero, for example 9:05. */
export function finishedUtcTime(text:string){return /^\d:[0-5]\d$/.test(text)?`0${text}`:text}
