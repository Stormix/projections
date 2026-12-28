---
section: fixes
---

- **`api-compatibility` reports a .NET struct becoming a `ref struct` as a binary and source break** (#1829). The reverse change breaks source callers using `scoped` value parameters. Older extractions supply this information through the type signature.
