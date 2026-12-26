---
section: fixes
---

- **`python-public-api` warns on conditional `__all__` assignments instead of silently using the last branch** (fixes #1455). When a module assigned or mutated `__all__` inside `if`/`else`, `try`/`except`, or `match` branches (such as a `sys.version_info` guard), the extractor previously overwrote `__all__` with whichever branch appeared last and emitted no warning. Conditional `__all__` assignments now emit a warning and fall back to the naming rule consistently regardless of branch ordering, matching computed `__all__` behavior without executing Python source. Thanks to @joefeser for reporting and fixing it.
