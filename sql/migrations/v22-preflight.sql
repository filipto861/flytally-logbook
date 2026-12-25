\set ON_ERROR_STOP on
\pset pager off
\if :{?expected_database}
\else
  \echo 'Required -v expected_database=... is missing. STOP.'
  SELECT 1/0; -- ON_ERROR_STOP must terminate with a non-zero exit
\endif

-- READ ONLY. Accepts the state before v22 and the finished v22 state, and nothing between.
BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path=public,pg_catalog;
SELECT set_config('flytally.expected_database', :'expected_database',true);

SELECT current_database() AS db,current_user AS db_user,pg_is_in_recovery() AS replica,now() AS observed_at;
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
  IF (registered=22)<>(fingerprint='877b7e6826818d1e28d2fdaa4ca300f9') THEN
    RAISE EXCEPTION 'v22: registry and function disagree - partial state';
  END IF;
END;
$v22$;

SELECT (SELECT MAX(version) FROM flytally_schema_migrations) AS registry_version,
  CASE md5(regexp_replace(prosrc,'\s+',' ','g')) WHEN '16d1319e425675c50f4b124966590637' THEN 'OLD: v22 is needed' ELSE 'NEW: v22 is applied' END AS purpose_function
FROM pg_proc WHERE oid='public.flytally_sync_flight_purpose()'::regprocedure;
SELECT COALESCE(NULLIF(purpose_code,''),'(none)') AS purpose_code,COUNT(*) AS flights FROM flights GROUP BY 1 ORDER BY 1;
-- Flights that name one of the three erased trainings but have no code. The migration does not change them.
SELECT COUNT(*) FILTER (WHERE certified_at IS NOT NULL) AS affected_certified,COUNT(*) FILTER (WHERE certified_at IS NULL) AS affected_uncertified
FROM flights WHERE UPPER(COALESCE(role,''))='DUAL' AND COALESCE(purpose_code,'')=''
  AND UPPER(COALESCE(task,'')) ~ '(FCL[.]140[.]H REFRESHER TRAINING|SFCL[.]160 TRAINING FLIGHT|BFCL[.]160 TRAINING FLIGHT)';
ROLLBACK;
