import "server-only";
import { sql } from "@/lib/db";
import { validateCurrencyRateSnapshot,type CurrencyRateSnapshot } from "@/lib/currency-rate-snapshot";

/** The pilot's own hourly rate for a stored registration on a date, or null when its currency data is inconsistent. */
export async function resolvedPrice(userId:number,registration:string,date:string):Promise<CurrencyRateSnapshot|null>{
  const rows=await sql`SELECT COALESCE(r.price_per_hour,a.default_price_per_hour) AS price_per_hour,CASE WHEN r.price_per_hour IS NOT NULL THEN r.currency_code ELSE a.default_price_currency_code END currency_code,CASE WHEN r.price_per_hour IS NOT NULL THEN r.currency_minor_units ELSE a.default_price_currency_minor_units END currency_minor_units,CASE WHEN r.price_per_hour IS NOT NULL THEN r.price_per_hour_decimal ELSE a.default_price_per_hour_decimal END::text rate_decimal FROM aircraft a LEFT JOIN LATERAL (SELECT price_per_hour,currency_code,currency_minor_units,price_per_hour_decimal FROM rates WHERE user_id=${userId} AND UPPER(TRIM(registration))=UPPER(TRIM(${registration})) AND (valid_from IS NULL OR valid_from='' OR valid_from<=${date}) ORDER BY valid_from DESC NULLS LAST,id DESC LIMIT 1) r ON TRUE WHERE a.user_id=${userId} AND UPPER(a.registration)=${registration} LIMIT 1` as CurrencyRateSnapshot[];
  return validateCurrencyRateSnapshot(rows[0]);
}
