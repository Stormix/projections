---
section: behaviour-changes
---

- **`dotnet-public-api` distinguishes more function pointer overloads.** Identity version 3 covers wrapped function pointers, indexer parameters and conversion returns. Even direct parameter IDs can change for generic parameters, tuples (named or unnamed), dynamic types, native integers and reordered or repeated calling convention modifiers. Regenerate saved extractions and update affected member IDs, containment links and rule exceptions. Thanks to @joefeser for the fix and the report (#1448).
