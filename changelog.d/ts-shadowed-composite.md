---
section: fixes
---

- **TypeScript public API extraction distinguishes shadowed type parameters inside composite types** (#1531). An inferred return of `keyof T` now shows when it refers to an outer parameter. Thanks to @joefeser for fixing it.
