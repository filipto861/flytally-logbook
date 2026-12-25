/** The registration as stored and shown: trimmed upper case, exactly what the unique constraint compares. */
export function storedRegistration(value:unknown){return String(value??"").trim().toUpperCase()}

/** Two spellings of one aircraft ("OK-ABC", "ok abc", "OKABC") share a key, so it cannot be added twice. */
export function registrationKey(value:unknown){return storedRegistration(value).replace(/[\s\p{Pd}]/gu,"")}
