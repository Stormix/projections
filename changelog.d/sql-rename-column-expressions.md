---
section: fixes
---

- **SQL schema extraction updates PostgreSQL and SQLite expressions after a column rename** (#1466). Partial and expression indexes, checks and generated columns follow the renamed column. Thanks to @joefeser for the fix.
