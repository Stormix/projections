-- dialect: sqlite
-- The changes a SQLite migration makes most: tables created, columns added, renamed and dropped,
-- indexes on them, and tables renamed.
CREATE TABLE teams (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
CREATE TABLE people (
  id INTEGER PRIMARY KEY,
  team_id INTEGER REFERENCES teams (id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  joined TEXT DEFAULT CURRENT_TIMESTAMP,
  code TEXT,
  upper_code TEXT GENERATED ALWAYS AS (upper(code)) VIRTUAL,
  legacy TEXT
);
CREATE INDEX people_team ON people (team_id, joined DESC);
CREATE UNIQUE INDEX people_email ON people (email) WHERE email <> '';
CREATE INDEX people_lower_code ON people (lower(code));
ALTER TABLE people ADD COLUMN nickname TEXT NOT NULL DEFAULT '';
ALTER TABLE people RENAME COLUMN team_id TO squad_id;
ALTER TABLE people DROP COLUMN legacy;
ALTER TABLE teams RENAME TO squads;
CREATE TABLE tags (name TEXT PRIMARY KEY, CONSTRAINT tags_short CHECK (length(name) < 20)) WITHOUT ROWID;
CREATE VIEW squad_sizes AS SELECT squad_id, count(*) AS size FROM people GROUP BY squad_id;
CREATE TABLE "main.users" (id INTEGER PRIMARY KEY, team_id INTEGER REFERENCES "main.users" (id));
CREATE INDEX people_code_desc ON people (lower(code) DESC);
CREATE TABLE Parents (id INTEGER PRIMARY KEY);
CREATE TABLE kids (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parents);
