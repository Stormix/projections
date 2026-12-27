-- dialect: sqlite
-- RENAME COLUMN rewrites a check that names the column, and a double-quoted name in it is a name,
-- not a string.
CREATE TABLE readings (old int CHECK ("old" > 0), unit text CHECK (unit IN ('c', 'f')));
ALTER TABLE readings RENAME COLUMN old TO renamed;
