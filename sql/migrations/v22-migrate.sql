\set ON_ERROR_STOP on
\pset pager off
\if :{?expected_database}
\else
  \echo 'Required -v expected_database=... is missing. STOP.'
  SELECT 1/0; -- ON_ERROR_STOP must terminate with a non-zero exit
\endif

-- Run only after v22-preflight.sql, with the owner's approval and a verified backup or branch.
-- Replaces one trigger function and registers v22. Changes no row of flights or of any history table.
-- Repeating it is harmless.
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
  -- Without these gates (lib/v132-schema.ts, lib/v148-schema.ts) the application would later put an old function back.
  IF (SELECT COUNT(*) FROM public.flytally_feature_migrations WHERE migration_key IN ('v1.32-integrity-foundation','v1.48-training-purpose-modularity'))<>2 THEN
    RAISE EXCEPTION 'v22: feature gate v1.32 or v1.48 has not run';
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
  IF NOT pg_has_role(current_user,(SELECT proowner FROM pg_proc WHERE oid='public.flytally_sync_flight_purpose()'::regprocedure),'USAGE') THEN
    RAISE EXCEPTION 'v22: current user does not own flytally_sync_flight_purpose()';
  END IF;
  -- The new function refuses unknown codes, so none may be stored where a save or a restore would meet it.
  IF EXISTS(
    SELECT 1 FROM (SELECT purpose_code FROM public.flights UNION ALL SELECT flight_data->>'purpose_code' FROM public.deleted_flights) stored,
      regexp_split_to_table(COALESCE(stored.purpose_code,''),'[|,]') part
    WHERE BTRIM(part)<>'' AND UPPER(BTRIM(part)) NOT IN ('LAPL_FCL140A_REFRESHER','LAPL_H_FCL140H_REFRESHER','SEP_TMG_FCL740A_REFRESHER',
      'SPL_SFCL160_TRAINING','BPL_BFCL160_TRAINING','AIRCRAFT_DIFFERENCES','AIRCRAFT_FAMILIARISATION')) THEN
    RAISE EXCEPTION 'v22: an unknown purpose code is stored - fail closed';
  END IF;
END;
$v22$;

CREATE OR REPLACE FUNCTION public.flytally_sync_flight_purpose() RETURNS trigger AS $purpose$
DECLARE
  given text[];
  is_dual boolean:=UPPER(COALESCE(NEW.role,''))='DUAL';
  is_instructed boolean:=BTRIM(COALESCE(NEW.instructor,''))<>'';
  -- The middle dot that separates task texts, written so that this file stays ASCII.
  separator text:=' '||convert_from('\xc2b7'::bytea,'UTF8')||' ';
  task_text text:=separator||UPPER(BTRIM(COALESCE(NEW.task,'')))||separator;
  unknown_code text;
  kept text;
  derived text;
BEGIN
  given:=ARRAY(SELECT UPPER(BTRIM(part)) FROM regexp_split_to_table(COALESCE(NEW.purpose_code,''),'[|,]') part WHERE BTRIM(part)<>'');
  -- The codes of lib/flight-purpose.ts in its priority order. A training code needs role DUAL, a
  -- general one DUAL or a named instructor. The four codes with a task text are also read from it.
  WITH known(n,code,needs_dual,task) AS (VALUES
    (1,'LAPL_FCL140A_REFRESHER',true,'FCL.140.A REFRESHER TRAINING'),
    (2,'LAPL_H_FCL140H_REFRESHER',true,NULL),
    (3,'SEP_TMG_FCL740A_REFRESHER',true,'FCL.740.A REFRESHER TRAINING'),
    (4,'SPL_SFCL160_TRAINING',true,NULL),
    (5,'BPL_BFCL160_TRAINING',true,NULL),
    (6,'AIRCRAFT_DIFFERENCES',false,'DIFFERENCES TRAINING'),
    (7,'AIRCRAFT_FAMILIARISATION',false,'FAMILIARISATION')
  ), allowed AS (SELECT * FROM known WHERE is_dual OR (is_instructed AND NOT needs_dual))
  SELECT (SELECT g FROM unnest(given) g WHERE g NOT IN (SELECT code FROM known) LIMIT 1),
    (SELECT string_agg(code,'|' ORDER BY n) FROM allowed WHERE code=ANY(given)),
    (SELECT code FROM allowed WHERE strpos(task_text,separator||task||separator)>0 ORDER BY n LIMIT 1)
  INTO unknown_code,kept,derived;
  IF unknown_code IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown flight purpose code: %',LEFT(unknown_code,60) USING ERRCODE='check_violation';
  END IF;
  NEW.purpose_code:=COALESCE(kept,derived,'');
  RETURN NEW;
END;
$purpose$ LANGUAGE plpgsql;

INSERT INTO public.flytally_schema_migrations(version,name) VALUES(22,'flight purpose codes preserved') ON CONFLICT(version) DO NOTHING;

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
END;
$v22$;
COMMIT;
