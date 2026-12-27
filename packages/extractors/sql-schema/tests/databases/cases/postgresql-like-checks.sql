-- dialect: postgresql
-- LIKE and ILIKE read as PostgreSQL stores them (`email ~~ '%@%'::text`), negated and with an ESCAPE too.
CREATE TABLE users (
  id integer PRIMARY KEY,
  email varchar(255) NOT NULL CHECK (email LIKE '%@%'),
  handle text CHECK (handle NOT ILIKE 'admin%'),
  code text CHECK (code LIKE 'a#_%' ESCAPE '#')
);
