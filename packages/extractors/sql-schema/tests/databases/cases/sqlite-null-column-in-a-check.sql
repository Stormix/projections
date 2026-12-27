-- dialect: sqlite
-- A column named null is a name in a check, never the keyword: CHECK ("null" > 0) rejects -1,
-- where CHECK (NULL > 0) accepts it.
CREATE TABLE scores ("null" INTEGER CHECK ("null" > 0), other INTEGER CHECK (NULL > 0));
