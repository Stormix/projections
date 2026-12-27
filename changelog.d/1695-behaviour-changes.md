---
section: behaviour-changes
---

- **Helm charts render with `--include-crds`, and ConfigMap configuration reads as fields** (#1695). `kubernetes-resources` and `tetragon-policies` now pass `--include-crds` to `helm template`, so a chart's `crds/` directory is in the extraction, as `helm install` creates it: comparisons across this upgrade show those CRDs as added. A ConfigMap value holding a YAML or JSON mapping now reads as its fields instead of `(N lines, sha256 …)`, so a saved extraction from before compares with one from after as changed fields on such ConfigMaps.
