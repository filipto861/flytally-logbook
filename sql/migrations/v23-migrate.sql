\set ON_ERROR_STOP on
\pset pager off
\if :{?expected_database}
\else
  \echo 'Required -v expected_database=... is missing. STOP.'
  SELECT 1/0; -- ON_ERROR_STOP must terminate with a non-zero exit
\endif

-- Run only after v23-preflight.sql, with the owner's approval and a verified backup or branch.
-- Adds the append-only table flight_verification_history, one trigger that fills it, one that protects
-- it and one that guards restoring a shared copy from the Trash. It replaces the function that guards
-- the origin of a shared copy. No existing row of any table is changed. Repeating it is harmless.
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
  owners text;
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
  -- Membership in the owner role is not enough: the new table would belong to the member, and the application,
  -- which connects as the owner, could then neither sign nor revoke.
  SELECT string_agg(DISTINCT pg_get_userbyid(owner),', ') INTO owners FROM (
    SELECT proowner FROM pg_proc WHERE oid='public.logbook_protect_source_provenance()'::regprocedure
    UNION ALL SELECT relowner FROM pg_class WHERE oid IN ('public.flight_verifications'::regclass,'public.deleted_flights'::regclass)) existing(owner);
  IF owners IS DISTINCT FROM current_user::text THEN
    RAISE EXCEPTION 'v23: run this as the role that owns the tables (%), not as %',owners,current_user;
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
  IF parts=7 THEN
    IF (SELECT COUNT(*) FROM pg_class WHERE oid IN (to_regclass('public.flight_verification_history'),to_regclass(pg_get_serial_sequence('public.flight_verification_history','id'))) AND pg_get_userbyid(relowner)=owners)
    +(SELECT COUNT(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND pg_get_userbyid(proowner)=owners AND proname IN
      ('flytally_record_verification_history','flytally_protect_verification_history','flytally_guard_shared_copy_restore'))<>5
    OR NOT has_table_privilege(owners,'public.flight_verification_history','SELECT') OR NOT has_table_privilege(owners,'public.flight_verification_history','INSERT')
    OR NOT has_sequence_privilege(owners,pg_get_serial_sequence('public.flight_verification_history','id'),'USAGE') THEN
      RAISE EXCEPTION 'v23: % does not own the new table, its sequence and the new functions, or cannot write to them',owners;
    END IF;
  END IF;
END;
$v23$;

-- No foreign keys, like the void archive: an entry stays when the flight is removed.
CREATE TABLE IF NOT EXISTS public.flight_verification_history(
  id BIGSERIAL PRIMARY KEY,
  verification_id BIGINT NOT NULL,
  flight_id BIGINT NOT NULL,
  flight_user_id BIGINT NOT NULL,
  signer_user_id BIGINT,
  verification_role TEXT NOT NULL,
  record_revision INTEGER NOT NULL,
  flight_hash TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  credential_snapshot JSONB NOT NULL,
  server_signature TEXT NOT NULL,
  status TEXT NOT NULL,
  signed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT NOT NULL,
  decision_note TEXT NOT NULL,
  -- recorded: written together with the signature or revocation. migrated: the state found by v23.
  origin TEXT NOT NULL CHECK(origin IN ('recorded','migrated')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_flight_verification_history_flight ON public.flight_verification_history(flight_user_id,flight_id,id);
CREATE INDEX IF NOT EXISTS idx_flight_verification_history_signer ON public.flight_verification_history(signer_user_id,id) WHERE signer_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_flight_verification_history_verification ON public.flight_verification_history(verification_id,id DESC);

CREATE OR REPLACE FUNCTION public.flytally_record_verification_history() RETURNS trigger AS $record$
BEGIN
  -- One entry for every state of a signature. Nothing is added when the newest entry already says it.
  IF (SELECT (h.verification_role,h.record_revision,h.flight_hash,h.payload_hash,h.credential_snapshot,h.server_signature,h.status,h.signed_at,h.revoked_at,h.revocation_reason,h.decision_note)
        IS NOT DISTINCT FROM
        (NEW.verification_role,NEW.record_revision,NEW.flight_hash,NEW.payload_hash,NEW.credential_snapshot,NEW.server_signature,NEW.status,NEW.signed_at,NEW.revoked_at,NEW.revocation_reason,NEW.decision_note)
      FROM public.flight_verification_history h WHERE h.verification_id=NEW.id ORDER BY h.id DESC LIMIT 1) IS TRUE THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.flight_verification_history(verification_id,flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,payload_hash,credential_snapshot,server_signature,status,signed_at,revoked_at,revocation_reason,decision_note,origin)
  VALUES(NEW.id,NEW.flight_id,NEW.flight_user_id,NEW.signer_user_id,
    NEW.verification_role,NEW.record_revision,NEW.flight_hash,NEW.payload_hash,NEW.credential_snapshot,NEW.server_signature,NEW.status,NEW.signed_at,NEW.revoked_at,NEW.revocation_reason,NEW.decision_note,'recorded');
  RETURN NEW;
END;
$record$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_flytally_record_verification_history ON public.flight_verifications;
CREATE TRIGGER trg_flytally_record_verification_history AFTER INSERT OR UPDATE ON public.flight_verifications
  FOR EACH ROW EXECUTE FUNCTION public.flytally_record_verification_history();

CREATE OR REPLACE FUNCTION public.flytally_protect_verification_history() RETURNS trigger AS $protect$
BEGIN
  RAISE EXCEPTION 'Flight verification history is immutable';
END;
$protect$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_flytally_protect_verification_history ON public.flight_verification_history;
CREATE TRIGGER trg_flytally_protect_verification_history BEFORE UPDATE OR DELETE ON public.flight_verification_history
  FOR EACH ROW EXECUTE FUNCTION public.flytally_protect_verification_history();

-- One entry per existing verification, from its present state and marked as migrated. A revocation that
-- a later signature had already overwritten is lost and is not invented here.
INSERT INTO public.flight_verification_history(verification_id,flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,payload_hash,credential_snapshot,server_signature,status,signed_at,revoked_at,revocation_reason,decision_note,origin)
SELECT v.id,v.flight_id,v.flight_user_id,v.signer_user_id,
  v.verification_role,v.record_revision,v.flight_hash,v.payload_hash,v.credential_snapshot,v.server_signature,v.status,v.signed_at,v.revoked_at,v.revocation_reason,v.decision_note,'migrated'
FROM public.flight_verifications v
WHERE NOT EXISTS(SELECT 1 FROM public.flight_verification_history h WHERE h.verification_id=v.id)
ORDER BY v.id;

-- As before v23, except for two things. The origin of a copy may go together with the copy once it is archived.
-- And a removed source is found by the exact revision and hash that the copy came from, also when that is an
-- earlier revision in its archive. Before, a source with a copy of an earlier revision could not be removed.
CREATE OR REPLACE FUNCTION public.logbook_protect_source_provenance() RETURNS TRIGGER AS $provenance$
      BEGIN
        IF TG_OP='DELETE' THEN
          -- It goes only with the copy itself, and only when the same evidence is archived: in the
          -- void archive written by this transaction, or in the Trash item of the copy.
          IF NOT EXISTS(SELECT 1 FROM public.flights f WHERE f.id=OLD.participant_flight_id)
            AND (EXISTS(
              SELECT 1 FROM public.voided_certified_flights v
              JOIN public.voided_flight_archive_items i ON i.voided_flight_id=v.id
              WHERE v.original_flight_id=OLD.participant_flight_id
                AND v.user_id=OLD.participant_user_id
                AND v.created_txid=txid_current()
                AND i.item_kind='SOURCE_PROVENANCE'
                AND i.source_data=to_jsonb(OLD)
            ) OR EXISTS(
              SELECT 1 FROM public.deleted_flights d
              WHERE d.original_flight_id=OLD.participant_flight_id
                AND d.user_id=OLD.participant_user_id
                AND d.restored_at IS NULL
                AND d.flight_data->'source_provenance'=to_jsonb(OLD)
            ))
          THEN
            RETURN OLD;
          END IF;
          RAISE EXCEPTION 'Flight source provenance is immutable';
        END IF;

        IF TG_OP='INSERT' THEN
          IF NEW.source_voided_flight_id IS NOT NULL
            AND NOT EXISTS(
              SELECT 1 FROM voided_certified_flights v
              WHERE v.id=NEW.source_voided_flight_id
                AND v.user_id=NEW.source_user_id
                AND v.original_flight_id=NEW.source_flight_id
                AND ((v.record_revision=NEW.source_revision AND v.certification_hash=NEW.source_hash)
                  OR EXISTS(
                    SELECT 1 FROM public.voided_flight_certified_revisions r
                    WHERE r.voided_flight_id=v.id AND r.revision_number=NEW.source_revision AND r.certification_hash=NEW.source_hash
                  ))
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
              AND ((v.record_revision=NEW.source_revision AND v.certification_hash=NEW.source_hash)
                OR EXISTS(
                  SELECT 1 FROM public.voided_flight_certified_revisions r
                  WHERE r.voided_flight_id=v.id AND r.revision_number=NEW.source_revision AND r.certification_hash=NEW.source_hash
                ))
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

-- An application that does not know about the archived origin must not restore half of a copy.
CREATE OR REPLACE FUNCTION public.flytally_guard_shared_copy_restore() RETURNS trigger AS $guard$
BEGIN
  IF NEW.flight_data ? 'source_provenance' AND NOT EXISTS(
    SELECT 1 FROM public.flight_source_provenance p
    WHERE p.participant_flight_id=NEW.restored_flight_id
      AND p.participant_user_id=NEW.user_id
      AND p.source_flight_id::text=NEW.flight_data->'source_provenance'->>'source_flight_id'
      AND p.source_revision::text=NEW.flight_data->'source_provenance'->>'source_revision'
      AND p.source_hash=NEW.flight_data->'source_provenance'->>'source_hash'
  ) THEN
    RAISE EXCEPTION 'A shared copy cannot be restored without its source provenance';
  END IF;
  RETURN NULL;
END;
$guard$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_flytally_guard_shared_copy_restore ON public.deleted_flights;
CREATE CONSTRAINT TRIGGER trg_flytally_guard_shared_copy_restore AFTER UPDATE ON public.deleted_flights
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.restored_at IS NULL AND NEW.restored_at IS NOT NULL)
  EXECUTE FUNCTION public.flytally_guard_shared_copy_restore();

INSERT INTO public.flytally_schema_migrations(version,name) VALUES(23,'instructor signature history and removable shared copies') ON CONFLICT(version) DO NOTHING;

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
  owners text;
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
  IF registered NOT IN (23)
    OR EXISTS(SELECT 1 FROM public.flytally_schema_migrations WHERE version<1 OR version>registered OR name IS DISTINCT FROM expected_names[version]) THEN
    RAISE EXCEPTION 'v23: registry must be exactly 1 through 23 with the known names';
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
  -- Membership in the owner role is not enough: the new table would belong to the member, and the application,
  -- which connects as the owner, could then neither sign nor revoke.
  SELECT string_agg(DISTINCT pg_get_userbyid(owner),', ') INTO owners FROM (
    SELECT proowner FROM pg_proc WHERE oid='public.logbook_protect_source_provenance()'::regprocedure
    UNION ALL SELECT relowner FROM pg_class WHERE oid IN ('public.flight_verifications'::regclass,'public.deleted_flights'::regclass)) existing(owner);
  IF owners IS DISTINCT FROM current_user::text THEN
    RAISE EXCEPTION 'v23: run this as the role that owns the tables (%), not as %',owners,current_user;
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
  IF parts=7 THEN
    IF (SELECT COUNT(*) FROM pg_class WHERE oid IN (to_regclass('public.flight_verification_history'),to_regclass(pg_get_serial_sequence('public.flight_verification_history','id'))) AND pg_get_userbyid(relowner)=owners)
    +(SELECT COUNT(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND pg_get_userbyid(proowner)=owners AND proname IN
      ('flytally_record_verification_history','flytally_protect_verification_history','flytally_guard_shared_copy_restore'))<>5
    OR NOT has_table_privilege(owners,'public.flight_verification_history','SELECT') OR NOT has_table_privilege(owners,'public.flight_verification_history','INSERT')
    OR NOT has_sequence_privilege(owners,pg_get_serial_sequence('public.flight_verification_history','id'),'USAGE') THEN
      RAISE EXCEPTION 'v23: % does not own the new table, its sequence and the new functions, or cannot write to them',owners;
    END IF;
  END IF;
END;
$v23$;
COMMIT;
