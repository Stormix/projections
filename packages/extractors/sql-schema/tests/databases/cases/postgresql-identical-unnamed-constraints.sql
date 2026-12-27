-- dialect: postgresql
-- Two unnamed constraints alike are two constraints: PostgreSQL names the second codes_code_key1 and
-- codes_level_check1.
CREATE TABLE codes (id int PRIMARY KEY, code text UNIQUE, level int CHECK (level > 0), CHECK (level > 0));
ALTER TABLE codes ADD UNIQUE (code);
