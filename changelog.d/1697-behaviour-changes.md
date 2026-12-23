---
section: behaviour-changes
---

- **`python-dependencies` projections of requirements files now include their ranges** (#1697). A requirements line that declares a range instead of pinning one version with `==` is now a dependency of the project rather than an entry in `metadata.skipped`, so the first comparison across this upgrade, or a snapshot taken before it, shows those dependencies as added. Their packages have no `version`, as nothing resolves a range without a lockfile.
