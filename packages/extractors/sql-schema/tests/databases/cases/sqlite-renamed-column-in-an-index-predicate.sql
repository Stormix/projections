-- dialect: sqlite
-- RENAME COLUMN rewrites a partial index's predicate that names the column.
CREATE TABLE readings (id INTEGER PRIMARY KEY, unit TEXT);
CREATE INDEX readings_unit ON readings (id) WHERE unit <> '';
ALTER TABLE readings RENAME COLUMN unit TO scale;
