-- dialect: sqlite
-- SQLite's catalog drops the names keys are declared with, but its CREATE TABLE keeps them.
CREATE TABLE teams (id INTEGER, code TEXT, CONSTRAINT teams_key PRIMARY KEY (id), CONSTRAINT teams_code UNIQUE (code));
CREATE TABLE people (
  id INTEGER PRIMARY KEY,
  team_id INTEGER CONSTRAINT people_team REFERENCES teams (id),
  email TEXT CONSTRAINT people_email UNIQUE,
  manager_id INTEGER,
  CONSTRAINT people_manager FOREIGN KEY (manager_id) REFERENCES people (id)
);
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  email TEXT COLLATE NOCASE,
  handle TEXT,
  CONSTRAINT accounts_email UNIQUE (email),
  CONSTRAINT accounts_handle UNIQUE (handle COLLATE NOCASE),
  CONSTRAINT accounts_handle_exact UNIQUE (handle)
);
CREATE TABLE parents (a INTEGER UNIQUE, b INTEGER UNIQUE);
CREATE TABLE children (
  x INTEGER,
  CONSTRAINT children_a FOREIGN KEY (x) REFERENCES parents (a),
  CONSTRAINT children_b FOREIGN KEY (x) REFERENCES parents (b) ON DELETE CASCADE,
  CONSTRAINT children_bracketed FOREIGN KEY (x) REFERENCES [parents] ([a]) ON UPDATE CASCADE
);
