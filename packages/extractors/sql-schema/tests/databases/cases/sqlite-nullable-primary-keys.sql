-- dialect: sqlite
-- A primary key column of a table with a rowid can hold NULL unless it is the rowid: an INTEGER
-- PRIMARY KEY is, but one declared PRIMARY KEY DESC isn't, and neither is a key of another type.
-- A key declared at the table's end, even (id DESC), is the rowid.
CREATE TABLE ascending (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE descending (id INTEGER PRIMARY KEY DESC, name TEXT);
CREATE TABLE coded (code TEXT PRIMARY KEY, name TEXT);
CREATE TABLE trailing (id INTEGER, name TEXT, PRIMARY KEY (id DESC));
