-- dialect: postgresql
-- A lone unnamed partial index, and two on the same column that differ only by their predicates.
CREATE TABLE accounts (id int PRIMARY KEY, email text, deleted_at timestamptz, plan text);
CREATE INDEX ON accounts (email) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX ON accounts (plan) WHERE plan = 'free';
CREATE UNIQUE INDEX ON accounts (plan) WHERE plan <> 'free';
