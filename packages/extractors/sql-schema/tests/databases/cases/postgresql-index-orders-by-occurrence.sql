-- dialect: postgresql
-- A column an index lists twice has an order for each time (`a ASC, a DESC`), and the quoted "A" is another column
-- than a, whose order it doesn't take.
CREATE TABLE t (a int, "A" int);
CREATE INDEX ix ON t (a ASC, a DESC);
CREATE INDEX iy ON t ("A" DESC, a);
