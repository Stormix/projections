---
section: fixes
credit: @joefeser for reporting and fixing it
---

- **SQL schema extraction preserves inline foreign key constraint names** (#1481). A subsequent `DROP CONSTRAINT` can now find and remove the named foreign key.
