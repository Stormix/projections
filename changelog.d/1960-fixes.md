---
section: fixes
---

- **`nestjs-routes` reads the whole project when `inputs.sources` names `./`** (#1960), as it does for `.`. It read no file for `./`, so the extraction had no routes.
