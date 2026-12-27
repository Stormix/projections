-- dialect: postgresql
-- A constraint declared without a name has the one PostgreSQL gives it, which a later statement
-- can drop it by.
CREATE TABLE teams (id int PRIMARY KEY);
CREATE TABLE people (id int PRIMARY KEY, team_id int REFERENCES teams (id), email text UNIQUE, age int CHECK (age > 0));
ALTER TABLE people DROP CONSTRAINT people_team_id_fkey;
ALTER TABLE people DROP CONSTRAINT people_email_key;
ALTER TABLE people DROP CONSTRAINT people_age_check;
CREATE TABLE badges (id int PRIMARY KEY, name text);
ALTER TABLE badges RENAME CONSTRAINT badges_pkey TO badges_key;
ALTER TABLE badges DROP CONSTRAINT badges_key;
