-- dialect: sqlite
-- Two unnamed checks alike are two checks.
CREATE TABLE codes (id INTEGER PRIMARY KEY, level INTEGER CHECK (level > 0), CHECK (level > 0));
