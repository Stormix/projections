---
section: fixes
---

- **Extractor SDK tool runners refuse Windows batch arguments that cannot be passed literally** (#1798). The .NET, Python, and Go SDKs report the argument's position without sharing its contents. Use a program rather than a batch file when passing repository data.
