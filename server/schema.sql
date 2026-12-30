CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS statuses (
  code text PRIMARY KEY, label text NOT NULL, color text NOT NULL DEFAULT '#5b7083',
  available boolean NOT NULL DEFAULT false,      -- can be sent on a call
  clears_call boolean NOT NULL DEFAULT false,    -- going to this status takes the unit off its call
  needs_call boolean NOT NULL DEFAULT false,     -- only makes sense while on a call
  sort int NOT NULL DEFAULT 100);
CREATE TABLE IF NOT EXISTS units (
  id serial PRIMARY KEY, callsign text NOT NULL UNIQUE, kind text NOT NULL DEFAULT '',
  status text NOT NULL REFERENCES statuses(code) ON UPDATE CASCADE, status_at timestamptz NOT NULL DEFAULT now(),
  lat double precision, lon double precision, loc_at timestamptz,
  active boolean NOT NULL DEFAULT true, sort int NOT NULL DEFAULT 100,
  CHECK (callsign ~ '^[A-Z0-9-]+$'));
CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY, username text NOT NULL UNIQUE, name text NOT NULL, pass text NOT NULL,
  roles text[] NOT NULL DEFAULT '{}', active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS unit_access (
  user_id int REFERENCES users ON DELETE CASCADE, unit_id int REFERENCES units ON DELETE CASCADE, PRIMARY KEY (user_id, unit_id));
CREATE TABLE IF NOT EXISTS sessions (
  token text PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE,
  unit_id int REFERENCES units ON DELETE SET NULL, seen_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS incident_types (
  code text PRIMARY KEY, label text NOT NULL, priority int NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 9),
  color text NOT NULL DEFAULT '#d9822b', active boolean NOT NULL DEFAULT true, CHECK (code ~ '^[A-Z0-9-]+$'));
CREATE TABLE IF NOT EXISTS call_counter (year int PRIMARY KEY, n int NOT NULL);
CREATE TABLE IF NOT EXISTS calls (
  id serial PRIMARY KEY, number text NOT NULL UNIQUE, short int NOT NULL,
  type text NOT NULL REFERENCES incident_types(code) ON UPDATE CASCADE, priority int NOT NULL,
  address text NOT NULL, cross_street text NOT NULL DEFAULT '', lat double precision, lon double precision,
  caller text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','closed')),
  disposition text NOT NULL DEFAULT '', created_by int REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
ALTER TABLE calls ADD COLUMN IF NOT EXISTS reopened boolean NOT NULL DEFAULT false;   -- shown as Reopened, so it isn't mistaken for a call to dispatch
CREATE INDEX IF NOT EXISTS calls_created ON calls (created_at DESC);
CREATE TABLE IF NOT EXISTS call_units (
  id serial PRIMARY KEY, call_id int NOT NULL REFERENCES calls, unit_id int NOT NULL REFERENCES units,
  assigned_at timestamptz NOT NULL DEFAULT now(), cleared_at timestamptz,
  times jsonb NOT NULL DEFAULT '{}');            -- first time each status was reached
CREATE UNIQUE INDEX IF NOT EXISTS one_call_per_unit ON call_units (unit_id) WHERE cleared_at IS NULL;
CREATE TABLE IF NOT EXISTS call_log (
  id bigserial PRIMARY KEY, call_id int NOT NULL REFERENCES calls, unit_id int REFERENCES units, user_id int REFERENCES users,
  at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), text text NOT NULL);
CREATE INDEX IF NOT EXISTS call_log_call ON call_log (call_id, at, id);
CREATE TABLE IF NOT EXISTS audit (
  id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), user_id int REFERENCES users, unit_id int,
  client_id text UNIQUE, input text NOT NULL, ok boolean NOT NULL, result text NOT NULL);
CREATE TABLE IF NOT EXISTS commands (
  id serial PRIMARY KEY, code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]+$'), label text NOT NULL, aliases text[] NOT NULL DEFAULT '{}',
  roles text[] NOT NULL DEFAULT '{dispatcher}', fields jsonb NOT NULL DEFAULT '[]', actions jsonb NOT NULL DEFAULT '[]',
  button boolean NOT NULL DEFAULT true, color text NOT NULL DEFAULT '#3d5468', sort int NOT NULL DEFAULT 100, active boolean NOT NULL DEFAULT true);
-- Which units to pick for a call. covers: areas, addresses and streets. plans: units by incident type; the one with no types is for every other call.
CREATE TABLE IF NOT EXISTS boxes (
  id serial PRIMARY KEY, name text NOT NULL UNIQUE, covers jsonb NOT NULL, plans jsonb NOT NULL, active boolean NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS map_items (
  id serial PRIMARY KEY, name text NOT NULL, kind text NOT NULL DEFAULT 'place', shape text NOT NULL CHECK (shape IN ('point','line','area')),
  coords jsonb NOT NULL, color text NOT NULL DEFAULT '#2f7fc1', note text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now());
-- The timeline can be added to but never edited or erased.
CREATE OR REPLACE FUNCTION no_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'The call timeline cannot be changed'; END $$;
DROP TRIGGER IF EXISTS call_log_locked ON call_log;
CREATE TRIGGER call_log_locked BEFORE UPDATE OR DELETE ON call_log FOR EACH ROW EXECUTE FUNCTION no_change();
DROP TRIGGER IF EXISTS audit_locked ON audit;
CREATE TRIGGER audit_locked BEFORE UPDATE OR DELETE ON audit FOR EACH ROW EXECUTE FUNCTION no_change();
-- Address checking
CREATE TABLE IF NOT EXISTS streets (id serial PRIMARY KEY, name text NOT NULL, base text NOT NULL, dir text NOT NULL, suf text NOT NULL, ranged boolean NOT NULL,
  lfrom int, lto int, rfrom int, rto int, zipl text NOT NULL DEFAULT '', zipr text NOT NULL DEFAULT '', line jsonb NOT NULL);
CREATE INDEX IF NOT EXISTS streets_base ON streets (base);
CREATE TABLE IF NOT EXISTS address_points (id serial PRIMARY KEY, num text NOT NULL, name text NOT NULL, base text NOT NULL, dir text NOT NULL, suf text NOT NULL, place text NOT NULL DEFAULT '', lat double precision NOT NULL, lon double precision NOT NULL);
CREATE INDEX IF NOT EXISTS address_points_base ON address_points (base, num);
-- yes: matched. no: didn't match, so it can't be dispatched. override: a dispatcher let it through, with a reason. unchecked: no address list was loaded.
ALTER TABLE calls ADD COLUMN IF NOT EXISTS verified text NOT NULL DEFAULT 'unchecked' CHECK (verified IN ('yes','no','override','unchecked'));
ALTER TABLE calls ADD COLUMN IF NOT EXISTS unverified_reason text NOT NULL DEFAULT '';
-- Units log in and out of service. A logged-out unit is hidden from the lists and can't be dispatched.
ALTER TABLE units ADD COLUMN IF NOT EXISTS on_duty boolean NOT NULL DEFAULT true;
ALTER TABLE units ADD COLUMN IF NOT EXISTS status_note text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS log_off boolean NOT NULL DEFAULT false;       -- set by LO while on a call: log the unit out as soon as it clears
-- Where a unit says it is, set by CL. It shows instead of the call's address until the unit's next move, and never changes the call.
ALTER TABLE units ADD COLUMN IF NOT EXISTS place text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS place_lat double precision;
ALTER TABLE units ADD COLUMN IF NOT EXISTS place_lon double precision;
ALTER TABLE units ADD COLUMN IF NOT EXISTS place_at timestamptz;
ALTER TABLE statuses ADD COLUMN IF NOT EXISTS free_only boolean NOT NULL DEFAULT false;   -- can't be used while on a call
-- How a call ended. Admins edit this list.
CREATE TABLE IF NOT EXISTS dispositions (code text PRIMARY KEY CHECK (code ~ '^[A-Z0-9-]+$'), label text NOT NULL, active boolean NOT NULL DEFAULT true);
-- More facts about calls and units, for call entry and searching. The unit's group, vehicle, radio and crew are copied onto
-- each call, so old records stay right after a unit is changed.
ALTER TABLE calls ADD COLUMN IF NOT EXISTS details jsonb NOT NULL DEFAULT '{}';
ALTER TABLE units ADD COLUMN IF NOT EXISTS grp text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS vehicle text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS radio text NOT NULL DEFAULT '';
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS grp text NOT NULL DEFAULT '';
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS vehicle text NOT NULL DEFAULT '';
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS radio text NOT NULL DEFAULT '';
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS crew jsonb NOT NULL DEFAULT '[]';
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS assigned_by int REFERENCES users;
-- Where a unit is transporting to. Until this is set, a unit's location is its call's address.
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS dest text NOT NULL DEFAULT '';
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS dest_address text NOT NULL DEFAULT '';
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS dest_lat double precision;
ALTER TABLE call_units ADD COLUMN IF NOT EXISTS dest_lon double precision;
