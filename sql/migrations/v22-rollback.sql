\set ON_ERROR_STOP on
\pset pager off
\if :{?expected_database}
\else
  \echo 'Required -v expected_database=... is missing. STOP.'
  SELECT 1/0; -- ON_ERROR_STOP must terminate with a non-zero exit
\endif

-- Emergency only. Puts back the function from before v22 and removes registry row 22.
-- First deploy the previous application version: the version that needs v22 will not start without it.
-- That previous version also works with v22 in place, so this script is normally not needed.
-- No flight is changed, but SPL, BPL and LAPL(H) training codes are erased again on every later save.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=public,pg_catalog;
SELECT set_config('flytally.expected_database', :'expected_database',true);
SELECT pg_advisory_xact_lock(704190104);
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
  IF registered NOT IN (21,22)
    OR EXISTS(SELECT 1 FROM public.flytally_schema_migrations WHERE version<1 OR version>registered OR name IS DISTINCT FROM expected_names[version]) THEN
    RAISE EXCEPTION 'v22: registry must be exactly 1 through 21 or 22 with the known names';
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
  IF fingerprint NOT IN (
    '16d1319e425675c50f4b124966590637', -- before v22, from lib/v148-schema.ts
    '877b7e6826818d1e28d2fdaa4ca300f9'  -- v22
  ) THEN
    RAISE EXCEPTION 'v22: unexpected flytally_sync_flight_purpose() body, fingerprint %',fingerprint;
  END IF;
END;
$v22$;

-- The original body contains a middle dot; it is inserted here so that this file stays ASCII.
DO $restore$
BEGIN
  EXECUTE 'CREATE OR REPLACE FUNCTION public.flytally_sync_flight_purpose() RETURNS trigger LANGUAGE plpgsql AS '||quote_literal(replace($purpose$
      DECLARE purpose_text TEXT;
      BEGIN
        purpose_text:=' <MIDDLE-DOT> '||UPPER(BTRIM(COALESCE(NEW.task,'')))||' <MIDDLE-DOT> ';
        IF UPPER(COALESCE(NEW.role,''))='DUAL' THEN
          IF purpose_text LIKE '% <MIDDLE-DOT> FCL.140.A REFRESHER TRAINING <MIDDLE-DOT> %' THEN
            NEW.purpose_code:='LAPL_FCL140A_REFRESHER';
          ELSIF purpose_text LIKE '% <MIDDLE-DOT> FCL.740.A REFRESHER TRAINING <MIDDLE-DOT> %' THEN
            NEW.purpose_code:='SEP_TMG_FCL740A_REFRESHER';
          ELSIF purpose_text LIKE '% <MIDDLE-DOT> DIFFERENCES TRAINING <MIDDLE-DOT> %' THEN
            NEW.purpose_code:='AIRCRAFT_DIFFERENCES';
          ELSIF purpose_text LIKE '% <MIDDLE-DOT> FAMILIARISATION <MIDDLE-DOT> %' THEN
            NEW.purpose_code:='AIRCRAFT_FAMILIARISATION';
          ELSE
            NEW.purpose_code:='';
          END IF;
        ELSIF BTRIM(COALESCE(NEW.instructor,''))<>'' THEN
          IF purpose_text LIKE '% <MIDDLE-DOT> DIFFERENCES TRAINING <MIDDLE-DOT> %' THEN
            NEW.purpose_code:='AIRCRAFT_DIFFERENCES';
          ELSIF purpose_text LIKE '% <MIDDLE-DOT> FAMILIARISATION <MIDDLE-DOT> %' THEN
            NEW.purpose_code:='AIRCRAFT_FAMILIARISATION';
          ELSE
            NEW.purpose_code:='';
          END IF;
        ELSE
          NEW.purpose_code:='';
        END IF;
        RETURN NEW;
      END;
    $purpose$,'<MIDDLE-DOT>',convert_from('\xc2b7'::bytea,'UTF8')));
END;
$restore$;
DELETE FROM public.flytally_schema_migrations WHERE version=22;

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
  IF registered NOT IN (21)
    OR EXISTS(SELECT 1 FROM public.flytally_schema_migrations WHERE version<1 OR version>registered OR name IS DISTINCT FROM expected_names[version]) THEN
    RAISE EXCEPTION 'v22: registry must be exactly 1 through 21 with the known names';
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
  IF fingerprint NOT IN ('16d1319e425675c50f4b124966590637') THEN
    RAISE EXCEPTION 'v22: unexpected flytally_sync_flight_purpose() body, fingerprint %',fingerprint;
  END IF;
END;
$v22$;
COMMIT;
