-- dialect: postgresql
-- RENAME COLUMN renames the column in every check and index predicate that uses it: PostgreSQL
-- keeps an expression as its parsed tree, by column number, not as text.
CREATE TABLE readings (id int PRIMARY KEY, level int CHECK (level > 0), unit text);
CREATE INDEX readings_unit_idx ON readings (id) WHERE unit <> '';
ALTER TABLE readings RENAME COLUMN level TO amount;
ALTER TABLE readings RENAME COLUMN unit TO scale;
