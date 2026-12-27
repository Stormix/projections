-- dialect: postgresql
-- A serial is a default from a sequence the column owns: a new type keeps it, and a new default
-- replaces it.
CREATE TABLE counters (id serial PRIMARY KEY, other serial, last serial);
ALTER TABLE counters ALTER COLUMN id TYPE bigint;
ALTER TABLE counters ALTER COLUMN other SET DEFAULT 0;
ALTER TABLE counters ALTER COLUMN last DROP DEFAULT;
