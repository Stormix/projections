---
section: fixes
---

- **A glob in `kubernetes-resources`' `helm.values` renders with the files it matches** (#1695). It used to pass validation, then be left out of the render with a note that it matched no files, so the chart rendered with its defaults. Each matching file is now given to Helm in path order, and a glob that matches nothing at a revision is recorded as missing there, as a missing file is.
