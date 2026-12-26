---
section: fixes
---

- **SQL schema extraction replays PostgreSQL foreign key drops from `DROP CONSTRAINT CASCADE`** (#1484). It tracks the index selected at declaration and preserves the generated primary key name across table renames. Thanks to @joefeser for the fix.
