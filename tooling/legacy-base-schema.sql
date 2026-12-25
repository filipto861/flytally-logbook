-- TEST-ONLY RECONSTRUCTION. This is not a production dump and never runs against production.
--
-- The tables below existed before the first registered migration (v1 in lib/db-optimization.ts),
-- so no script in this repository creates them. Everything newer comes from the real runtime
-- statements: tooling/bootstrap-browser-smoke-db.mjs runs lib/db-optimization.ts and the
-- lib/runtime-schema.ts gates on top of this file. Do not add anything here that a migration
-- or a gate creates (later columns, tables, indexes, functions or triggers).
--
-- Sources for the reconstruction:
--   * columns that lib/ and app/ read or write but that no migration adds (the export/restore
--     INSERT lists in app/(protected)/export/actions.ts are the closest thing to an inventory);
--   * columns that the migrations and gates themselves expect (for example track_points.seq);
--   * unique keys that production ON CONFLICT clauses name for these tables;
--   * legacy money is DOUBLE PRECISION and airports is UNIQUE(user_id,ident): both were read from
--     production and recorded in the pre-November documents (see git history, 2026-10-11 and 10-16).
-- NOT NULL, defaults, foreign keys and the remaining types are assumptions taken over from the
-- earlier hand-written browser fixture. They have not been compared with production.

CREATE TABLE users(
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE user_credentials(
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE user_settings(
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  timezone TEXT NOT NULL DEFAULT 'Europe/Prague',
  currency TEXT NOT NULL DEFAULT 'CZK',
  home_airport TEXT NOT NULL DEFAULT '',
  default_role TEXT NOT NULL DEFAULT 'PIC',
  preferences_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE user_expiries(
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  expiry_date DATE NOT NULL,
  warning_days INTEGER NOT NULL DEFAULT 30,
  note TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE airports(
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL DEFAULT 0,
  ident TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  municipality TEXT NOT NULL DEFAULT '',
  iso_country TEXT NOT NULL DEFAULT '',
  latitude_deg DOUBLE PRECISION,
  longitude_deg DOUBLE PRECISION,
  source TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  closed INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id,ident)
);
CREATE TABLE aircraft(
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  registration TEXT NOT NULL,
  aircraft_type TEXT NOT NULL DEFAULT '',
  icao_type TEXT NOT NULL DEFAULT '',
  aircraft_class TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '',
  default_role TEXT NOT NULL DEFAULT 'PIC',
  billing_basis TEXT NOT NULL DEFAULT 'BLOCK',
  default_price_per_hour DOUBLE PRECISION NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id,registration)
);
CREATE TABLE rates(
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  registration TEXT NOT NULL,
  aircraft_type TEXT NOT NULL DEFAULT '',
  valid_from TEXT,
  price_per_hour DOUBLE PRECISION NOT NULL DEFAULT 0,
  dry_price_per_hour DOUBLE PRECISION,
  source TEXT NOT NULL DEFAULT '',
  UNIQUE(user_id,registration,valid_from)
);
CREATE TABLE flights(
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '',
  registration TEXT NOT NULL DEFAULT '',
  aircraft_type TEXT NOT NULL DEFAULT '',
  aircraft_class TEXT NOT NULL DEFAULT '',
  departure TEXT NOT NULL DEFAULT '',
  arrival TEXT NOT NULL DEFAULT '',
  off_block TEXT NOT NULL DEFAULT '',
  takeoff TEXT NOT NULL DEFAULT '',
  landing TEXT NOT NULL DEFAULT '',
  on_block TEXT NOT NULL DEFAULT '',
  starts INTEGER NOT NULL DEFAULT 0,
  commander TEXT NOT NULL DEFAULT '',
  instructor TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  task TEXT NOT NULL DEFAULT '',
  price_per_hour DOUBLE PRECISION DEFAULT 0,
  billing_basis TEXT NOT NULL DEFAULT 'BLOCK',
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE flight_tracks(
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  flight_id BIGINT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  point_count INTEGER NOT NULL DEFAULT 0,
  distance_km NUMERIC NOT NULL DEFAULT 0,
  start_utc TIMESTAMPTZ,
  end_utc TIMESTAMPTZ,
  min_alt_m NUMERIC,
  max_alt_m NUMERIC,
  coordinates_json TEXT NOT NULL DEFAULT '[]',
  overview_coordinates_json TEXT NOT NULL DEFAULT '[]',
  overview_version INTEGER NOT NULL DEFAULT 1
);
-- Historic legacy points: still deleted with their track, no longer written or exported.
CREATE TABLE track_points(
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  track_id BIGINT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0
);
