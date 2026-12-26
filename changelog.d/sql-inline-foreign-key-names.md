---
section: fixes
---

- **SQL schema extraction preserves inline foreign key constraint names** (#1481). A subsequent `DROP CONSTRAINT` can now find and remove the named foreign key. Thanks to @joefeser for reporting and fixing it.
