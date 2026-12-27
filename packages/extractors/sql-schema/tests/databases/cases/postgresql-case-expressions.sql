-- dialect: postgresql
-- A CASE reads as PostgreSQL stores it: with parentheses around its conditions, casts on its strings and an ELSE NULL
-- where it has no ELSE.
CREATE TABLE scores (
  id integer PRIMARY KEY,
  points integer NOT NULL,
  band text GENERATED ALWAYS AS (CASE WHEN points > 0 THEN 'positive' ELSE 'negative' END) STORED,
  CHECK (CASE WHEN points > 100 THEN false END IS NULL)
);
