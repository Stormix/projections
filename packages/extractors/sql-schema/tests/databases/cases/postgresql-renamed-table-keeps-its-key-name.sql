-- dialect: postgresql
-- Renaming a table doesn't rename its constraints: the primary key is still parents_pkey.
CREATE TABLE parents (id int PRIMARY KEY, name text);
ALTER TABLE parents RENAME TO guardians;
ALTER TABLE guardians DROP CONSTRAINT parents_pkey;
CREATE TABLE wards (id int, CONSTRAINT wards_pkey PRIMARY KEY (id));
ALTER TABLE wards RENAME TO charges;
ALTER TABLE charges DROP CONSTRAINT charges_pkey;
CREATE TABLE ledgers (id int PRIMARY KEY);
ALTER TABLE ledgers RENAME TO journals;
ALTER TABLE journals DROP CONSTRAINT IF EXISTS journals_pkey;
