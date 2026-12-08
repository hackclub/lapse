-- Extensions the schema's indexes need, for `db:push`: unlike `migrate deploy`, a push doesn't run the migration that
-- creates them, so `Timelapse_name_trgm_idx` would fail on a fresh database.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
