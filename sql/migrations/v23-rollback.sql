\set ON_ERROR_STOP on
\pset pager off
\if :{?expected_database}
\else
  \echo 'Required -v expected_database=... is missing. STOP.'
  SELECT 1/0; -- ON_ERROR_STOP must terminate with a non-zero exit
\endif

-- Emergency only. Puts back the function from before v23 and removes registry row 23.
-- First deploy the previous application version: the version that needs v23 will not start without it.
-- That previous version also works with v23 in place, so this script is normally not needed.
-- The history table and its triggers stay and keep recording: they are evidence, and the previous
-- version works with them. Copies cannot be removed again until v23 is applied again. The guard on the
-- Trash stays as well, so that no copy that is in the Trash can come back without its origin.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=public,pg_catalog;
SELECT set_config('flytally.expected_database', :'expected_database',true);
SELECT pg_advisory_xact_lock(704190104);
DO $v23$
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
    'flight purpose codes preserved',
    'instructor signature history and removable shared copies'
  ];
  registered integer;
  origin_function text;
  parts integer;
BEGIN
  IF current_database() IS DISTINCT FROM current_setting('flytally.expected_database',true) THEN
    RAISE EXCEPTION 'v23: wrong database target';
  END IF;
  IF pg_is_in_recovery() THEN
    RAISE EXCEPTION 'v23: cannot run on a recovery replica';
  END IF;
  IF to_regclass('public.flytally_schema_migrations') IS NULL THEN
    RAISE EXCEPTION 'v23: migration registry absent';
  END IF;
  SELECT COUNT(*) INTO registered FROM public.flytally_schema_migrations;
  IF registered NOT IN (22,23)
    OR EXISTS(SELECT 1 FROM public.flytally_schema_migrations WHERE version<1 OR version>registered OR name IS DISTINCT FROM expected_names[version]) THEN
    RAISE EXCEPTION 'v23: registry must be exactly 1 through 22 or 23 with the known names';
  END IF;
  -- The function that guards the origin of a shared copy: from v20, or from v23.
  SELECT md5(regexp_replace(p.prosrc,'\s+',' ','g')) INTO origin_function FROM pg_proc p
    JOIN pg_trigger t ON t.tgfoid=p.oid AND t.tgrelid=to_regclass('public.flight_source_provenance')
    WHERE t.tgname='trg_logbook_protect_source_provenance' AND t.tgenabled='O' AND t.tgtype=31
      AND p.oid=to_regprocedure('public.logbook_protect_source_provenance()');
  IF origin_function IS NULL OR origin_function NOT IN ('84301032cfc670cdce9d48cf7ae10668','a8566f2f02161c619440f29929110565') THEN
    RAISE EXCEPTION 'v23: unexpected logbook_protect_source_provenance(), fingerprint %',COALESCE(origin_function,'none');
  END IF;
  IF (registered=23)<>(origin_function='a8566f2f02161c619440f29929110565') THEN
    RAISE EXCEPTION 'v23: registry and function disagree - partial state';
  END IF;
  IF NOT pg_has_role(current_user,(SELECT proowner FROM pg_proc WHERE oid='public.logbook_protect_source_provenance()'::regprocedure),'USAGE')
    OR NOT pg_has_role(current_user,(SELECT relowner FROM pg_class WHERE oid='public.flight_verifications'::regclass),'USAGE')
    OR NOT pg_has_role(current_user,(SELECT relowner FROM pg_class WHERE oid='public.deleted_flights'::regclass),'USAGE') THEN
    RAISE EXCEPTION 'v23: current user does not own the objects to change';
  END IF;
  -- The parts that v23 adds: all of them (also after a rollback, which keeps the evidence) or none.
  SELECT (SELECT COUNT(*) FROM pg_class WHERE oid=to_regclass('public.flight_verification_history'))
    +(SELECT COUNT(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
      ('flytally_record_verification_history','flytally_protect_verification_history','flytally_guard_shared_copy_restore'))
    +(SELECT COUNT(*) FROM pg_trigger WHERE tgname IN
      ('trg_flytally_record_verification_history','trg_flytally_protect_verification_history','trg_flytally_guard_shared_copy_restore'))
  INTO parts;
  IF parts NOT IN (0,7) OR (registered=23 AND parts<>7) THEN
    RAISE EXCEPTION 'v23: % of 7 new parts exist - partial state',parts;
  END IF;
  IF parts=7 AND (
    (SELECT string_agg(attname||' '||format_type(atttypid,atttypmod),',' ORDER BY attnum) FROM pg_attribute
      WHERE attrelid=to_regclass('public.flight_verification_history') AND attnum>0 AND NOT attisdropped)
      IS DISTINCT FROM 'id bigint,verification_id bigint,flight_id bigint,flight_user_id bigint,signer_user_id bigint,verification_role text,record_revision integer,flight_hash text,payload_hash text,credential_snapshot jsonb,server_signature text,status text,signed_at timestamp with time zone,revoked_at timestamp with time zone,revocation_reason text,decision_note text,origin text,recorded_at timestamp with time zone'
    OR (SELECT COUNT(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgenabled='O' AND (t.tgname,t.tgrelid,t.tgtype,md5(regexp_replace(p.prosrc,'\s+',' ','g'))) IN (
        ('trg_flytally_record_verification_history',to_regclass('public.flight_verifications'),21,'fc0c2a0f506da593c11cacc191770c2e'),
        ('trg_flytally_protect_verification_history',to_regclass('public.flight_verification_history'),27,'674d2eb7ddac7df75bdc27d8212e6a02'),
        ('trg_flytally_guard_shared_copy_restore',to_regclass('public.deleted_flights'),17,'da51c23b122b231a13efeb3a3f060316')))<>3
  ) THEN
    RAISE EXCEPTION 'v23: the history table, a trigger or a function differs from v23';
  END IF;
END;
$v23$;

CREATE OR REPLACE FUNCTION public.logbook_protect_source_provenance() RETURNS TRIGGER AS $provenance$
      BEGIN
        IF TG_OP='DELETE' THEN
          RAISE EXCEPTION 'Flight source provenance is immutable';
        END IF;

        IF TG_OP='INSERT' THEN
          IF NEW.source_voided_flight_id IS NOT NULL
            AND NOT EXISTS(
              SELECT 1 FROM voided_certified_flights v
              WHERE v.id=NEW.source_voided_flight_id
                AND v.user_id=NEW.source_user_id
                AND v.original_flight_id=NEW.source_flight_id
                AND v.record_revision=NEW.source_revision
                AND v.certification_hash=NEW.source_hash
            )
          THEN
            RAISE EXCEPTION 'Flight source provenance does not match its source tombstone';
          END IF;
          RETURN NEW;
        END IF;

        IF OLD.source_voided_flight_id IS NULL
          AND NEW.source_voided_flight_id IS NOT NULL
          AND (to_jsonb(OLD)-'source_voided_flight_id'-'updated_at')
              IS NOT DISTINCT FROM
              (to_jsonb(NEW)-'source_voided_flight_id'-'updated_at')
          AND EXISTS(
            SELECT 1 FROM voided_certified_flights v
            WHERE v.id=NEW.source_voided_flight_id
              AND v.user_id=NEW.source_user_id
              AND v.original_flight_id=NEW.source_flight_id
              AND v.record_revision=NEW.source_revision
              AND v.certification_hash=NEW.source_hash
              AND v.created_txid=txid_current()
          )
        THEN
          RETURN NEW;
        END IF;
        IF to_jsonb(OLD) IS DISTINCT FROM to_jsonb(NEW) THEN
          RAISE EXCEPTION 'Flight source provenance is immutable';
        END IF;
        RETURN NEW;
      END;
    $provenance$ LANGUAGE plpgsql;
DELETE FROM public.flytally_schema_migrations WHERE version=23;
SELECT 'v23 ROLLED BACK' AS result,MAX(version) AS registry_version,(SELECT COUNT(*) FROM flight_verification_history) AS kept_history_entries FROM flytally_schema_migrations;
COMMIT;
