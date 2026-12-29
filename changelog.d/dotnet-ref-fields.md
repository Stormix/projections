---
section: fixes
---

- **`api-compatibility` distinguishes .NET ref fields from value fields** (#1828, #1783). Changing between them can break compiled callers. Changing whether callers can write through a reference or rebind it to a readonly variable can break recompilation.
