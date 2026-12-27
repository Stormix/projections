-- dialect: postgresql
-- A foreign key binds to the unique index that backs its referenced columns when it's declared
-- (pg_constraint.conindid), so dropping the primary key with CASCADE drops the key too, though a
-- unique index on the same column remains.
CREATE TABLE parents (id int PRIMARY KEY);
CREATE UNIQUE INDEX parents_id_key ON parents (id);
CREATE TABLE children (id int PRIMARY KEY, parent_id int REFERENCES parents (id));
ALTER TABLE parents DROP CONSTRAINT parents_pkey CASCADE;
