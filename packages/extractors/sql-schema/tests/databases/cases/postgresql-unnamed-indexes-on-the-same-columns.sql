-- dialect: postgresql
-- Unnamed indexes on the same columns are two indexes, whether their order differs or nothing does: PostgreSQL
-- names the second notes_id_idx1 and notes_label_id_idx1. A different predicate tells them apart (#1831), these don't.
CREATE TABLE notes (id serial PRIMARY KEY, label boolean);
CREATE INDEX ON notes (id);
CREATE INDEX ON notes (id DESC);
CREATE INDEX ON notes (label, id);
CREATE INDEX ON notes (label, id);
