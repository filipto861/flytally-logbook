/** The registration as stored and shown: trimmed upper case, exactly what the unique constraint compares. */
export function storedRegistration(value:unknown){return String(value??"").trim().toUpperCase()}

/** Every white space and dash character, as a list so that SQL translate() can drop exactly the same ones. */
export const REGISTRATION_SEPARATORS="\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\u002d\u058a\u05be\u1400\u1806\u2010\u2011\u2012\u2013\u2014\u2015\u2e17\u2e1a\u2e3a\u2e3b\u2e40\u2e5d\u301c\u3030\u30a0\ufe31\ufe32\ufe58\ufe63\uff0d";

/** Two spellings of one aircraft ("OK-ABC", "ok abc", "OKABC") share a key, so it cannot be added twice. */
export function registrationKey(value:unknown){return [...storedRegistration(value)].filter(character=>!REGISTRATION_SEPARATORS.includes(character)).join("")}
