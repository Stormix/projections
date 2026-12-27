-- dialect: postgresql
-- The changes a migration makes most: columns added, altered, renamed and dropped, with the keys,
-- indexes and checks that follow them.
CREATE TYPE mood AS ENUM ('sad', 'ok');
ALTER TYPE mood ADD VALUE 'happy';
CREATE TABLE teams (id serial PRIMARY KEY, name varchar(80) NOT NULL UNIQUE);
CREATE TABLE people (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  team_id int REFERENCES teams ON DELETE SET NULL,
  email text NOT NULL,
  feeling mood DEFAULT 'ok',
  score numeric(5, 2) CHECK (score >= 0),
  doubled numeric GENERATED ALWAYS AS (score * 2) STORED,
  legacy text
);
CREATE INDEX people_email_idx ON people (lower(email));
CREATE INDEX people_team_idx ON people (team_id, id DESC);
CREATE INDEX people_recent_idx ON people (id DESC NULLS LAST);
CREATE INDEX z_idx ON people (email);
CREATE INDEX a_idx ON people (email);
ALTER TABLE people ADD COLUMN nickname varchar(40) DEFAULT '';
ALTER TABLE people ALTER COLUMN nickname SET NOT NULL;
ALTER TABLE people ALTER COLUMN email TYPE varchar(320);
ALTER TABLE people RENAME COLUMN team_id TO squad_id;
ALTER TABLE people DROP COLUMN legacy;
ALTER TABLE people ADD CONSTRAINT people_email_key UNIQUE (email);
ALTER TABLE people ADD CONSTRAINT people_nickname_check CHECK (nickname <> 'root') NOT VALID;
ALTER TABLE teams RENAME TO squads;
ALTER INDEX people_team_idx RENAME TO people_squad_idx;
ALTER TABLE people RENAME CONSTRAINT people_email_key TO people_email_unique;
CREATE VIEW squad_sizes AS SELECT squad_id, count(*) AS size FROM people GROUP BY squad_id;
CREATE SCHEMA main;
CREATE TABLE main.ledgers (id int PRIMARY KEY, total numeric(10));
CREATE TYPE tone AS ENUM ('a, b', 'c');
ALTER TABLE squads ADD CONSTRAINT squads_initial CHECK (length(name::char(1)) = 1);
CREATE INDEX squads_name_desc_idx ON squads ((upper(name) || (id - (id - 1))::text) DESC NULLS LAST);
CREATE INDEX people_recent_first_idx ON people (id DESC NULLS FIRST, email NULLS FIRST);
