/** Plain decimal number as PostgreSQL and JavaScript print it, optionally negative. */
const PLAIN_NUMBER=/^-?\d+(?:\.\d+)?$/;
/** A spreadsheet evaluates a cell that starts with one of these, even when it is quoted. */
const EVALUATED_START=/^[=+\-@\t\r]/;

/**
 * One quoted CSV cell. A value a spreadsheet would evaluate gets a leading apostrophe, which marks it as text.
 * Only a plain number in a column declared "number" is exempt, so signed numbers stay numbers.
 * Any other content of a numeric column follows the text rule.
 */
export function csvCell(value:string,type:"text"|"number"="text"):string{
  const literal=type==="number"&&PLAIN_NUMBER.test(value);
  const text=!literal&&EVALUATED_START.test(value)?`'${value}`:value;
  return `"${text.replaceAll('"','""')}"`;
}
