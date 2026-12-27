-- dialect: sqlite
-- Two unnamed foreign keys alike but for their actions: SQLite lists them in another order than they're written, and
-- each still compares with its own.
CREATE TABLE parents (id INTEGER PRIMARY KEY);
CREATE TABLE children (
  id INTEGER PRIMARY KEY,
  parent_id INTEGER,
  FOREIGN KEY (parent_id) REFERENCES parents (id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id) REFERENCES parents (id) ON DELETE SET NULL
);
