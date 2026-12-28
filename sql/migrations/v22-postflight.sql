\set ON_ERROR_STOP on
\pset pager off
\if :{?expected_database}
\else
  \echo 'Required -v expected_database=... is missing. STOP.'
  SELECT 1/0; -- ON_ERROR_STOP must terminate with a non-zero exit
\endif

-- Proves the function body and its behaviour. The probe is a temporary table with the same trigger
-- function; from then on the transaction is read only, and it ends with ROLLBACK.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=public,pg_catalog;
SELECT set_config('flytally.expected_database', :'expected_database',true);
CREATE TEMP TABLE v22_probe(id integer,role text,instructor text,task text,purpose_code text) ON COMMIT DROP;
CREATE TRIGGER v22_probe BEFORE INSERT OR UPDATE ON v22_probe FOR EACH ROW EXECUTE FUNCTION public.flytally_sync_flight_purpose();
SET TRANSACTION READ ONLY;
DO $v22$
DECLARE
  expected_names text[] := ARRAY[
    'flight audit and locking',
    'backups and recoverable trash',
    'core query indexes',
    'restore and route performance indexes',
    'EASA FCL.050 flight logbook fields',
    'FCL.050 structured aircraft, FSTD and certification',
    'certified flight correction revisions',
    'certified FSTD correction revisions',
    'private beta authentication foundation',
    'private pilot connections',
    'instructor flight approvals',
    'shared flight participation',
    'crew connections and verified approvals',
    'user-owned structured flight expenses',
    'Safety Pilot connected PIC collaboration',
    'general PIC invitation provenance',
    'historical flight aircraft identity preservation',
    'aircraft default operation type',
    'aircraft default engine type',
    'certified flight void archive and provenance',
    'source-backed currency exact-money',
    'flight purpose codes preserved'
  ];
  registered integer;
  fingerprint text;
BEGIN
  IF current_database() IS DISTINCT FROM current_setting('flytally.expected_database',true) THEN
    RAISE EXCEPTION 'v22: wrong database target';
  END IF;
  IF pg_is_in_recovery() THEN
    RAISE EXCEPTION 'v22: cannot run on a recovery replica';
  END IF;
  IF to_regclass('public.flytally_schema_migrations') IS NULL OR to_regclass('public.flytally_feature_migrations') IS NULL THEN
    RAISE EXCEPTION 'v22: migration registry absent';
  END IF;
  SELECT COUNT(*) INTO registered FROM public.flytally_schema_migrations;
  IF registered NOT IN (22)
    OR EXISTS(SELECT 1 FROM public.flytally_schema_migrations WHERE version<1 OR version>registered OR name IS DISTINCT FROM expected_names[version]) THEN
    RAISE EXCEPTION 'v22: registry must be exactly 1 through 22 with the known names';
  END IF;
  -- Without this gate the application would later put the old function back.
  IF NOT EXISTS(SELECT 1 FROM public.flytally_feature_migrations WHERE migration_key='v1.48-training-purpose-modularity') THEN
    RAISE EXCEPTION 'v22: feature gate v1.48 has not run';
  END IF;
  IF to_regprocedure('public.flytally_sync_flight_purpose()') IS NULL
    OR (SELECT COUNT(*) FROM pg_trigger WHERE tgrelid='public.flights'::regclass AND NOT tgisinternal AND tgenabled='O'
      AND tgname='trg_flytally_sync_flight_purpose' AND tgfoid='public.flytally_sync_flight_purpose()'::regprocedure
      AND pg_get_triggerdef(oid) LIKE '%BEFORE INSERT OR UPDATE OF role, task, instructor, purpose_code ON public.flights FOR EACH ROW EXECUTE FUNCTION %')<>1 THEN
    RAISE EXCEPTION 'v22: purpose trigger or function missing, disabled or different';
  END IF;
  SELECT md5(regexp_replace(prosrc,'\s+',' ','g')) INTO fingerprint FROM pg_proc WHERE oid='public.flytally_sync_flight_purpose()'::regprocedure;
  IF fingerprint NOT IN ('877b7e6826818d1e28d2fdaa4ca300f9') THEN
    RAISE EXCEPTION 'v22: unexpected flytally_sync_flight_purpose() body, fingerprint %',fingerprint;
  END IF;
  INSERT INTO v22_probe SELECT row_number() OVER (),'DUAL','FI','',code FROM unnest(ARRAY[
    'LAPL_FCL140A_REFRESHER','LAPL_H_FCL140H_REFRESHER','SEP_TMG_FCL740A_REFRESHER','SPL_SFCL160_TRAINING',
    'BPL_BFCL160_TRAINING','AIRCRAFT_DIFFERENCES','AIRCRAFT_FAMILIARISATION']) code;
  UPDATE v22_probe SET purpose_code=purpose_code;
  IF (SELECT COUNT(DISTINCT purpose_code) FROM v22_probe WHERE purpose_code<>'')<>7 THEN
    RAISE EXCEPTION 'v22 postflight: a known purpose code was not kept';
  END IF;
  DELETE FROM v22_probe;
  INSERT INTO v22_probe VALUES(1,'DUAL','FI','FCL.740.A refresher training',''),(2,'PIC','FI','','SPL_SFCL160_TRAINING'),(3,'PIC','','','AIRCRAFT_DIFFERENCES');
  IF (SELECT string_agg(purpose_code,',' ORDER BY id) FROM v22_probe) IS DISTINCT FROM 'SEP_TMG_FCL740A_REFRESHER,,' THEN
    RAISE EXCEPTION 'v22 postflight: task text or role rule changed';
  END IF;
  BEGIN
    INSERT INTO v22_probe VALUES(4,'DUAL','FI','','NOT_A_CODE');
    RAISE EXCEPTION 'v22 postflight: an unknown code was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$v22$;
SELECT 'v22 PASS' AS result,(SELECT COUNT(*) FROM flytally_schema_migrations) AS migrations,(SELECT COUNT(*) FROM flights) AS flights;
ROLLBACK;
