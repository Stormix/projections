---
section: fixes
credit: @joefeser for the fix
---

- **SQL schema extraction preserves unnamed partial indexes with distinct predicates** (#1470). The first index keeps its existing ID. Only collisions need a predicate suffix.
