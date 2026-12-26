---
section: fixes
---

- **SQL schema extraction preserves SQLite child foreign keys through parent table rebuilds** (#1482). Dropping a parent table retains the foreign keys declared by surviving child tables. Thanks to @joefeser for reporting and fixing it.
