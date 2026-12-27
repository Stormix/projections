-- dialect: sqlite
-- A foreign key names the table it references: dropping that table leaves the key, and a key to
-- a table that doesn't exist keeps its target when its own table changes.
CREATE TABLE teams (id INTEGER PRIMARY KEY);
CREATE TABLE people (id INTEGER PRIMARY KEY, team_id INTEGER REFERENCES teams (id));
DROP TABLE teams;
CREATE TABLE notes (id INTEGER PRIMARY KEY, owner_id INTEGER REFERENCES owners (id));
ALTER TABLE notes RENAME COLUMN id TO note_id;
