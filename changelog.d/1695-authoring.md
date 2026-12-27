---
section: authoring
---

- **`projections explore` proposes each Helm chart** (#1695): one `kubernetes-resources` candidate per chart, rendered with the chart-testing values its own CI checks (`ci/*-values.yaml`, together when they don't conflict, else the first, as its note says) or its defaults. In a repository of many charts, explore lists the first 5 and a sweep tries the 5 that recent changes touched most ([docs](docs/builtins/extractors/kubernetes-resources.md#helm-charts-in-explore)).
- **SDK: `parse_yaml_within` and `Network::only_with_remote`** (#1695). The Rust extractor SDK parses a possibly hostile YAML document within a budget of nodes and of text bytes, alias copies included, and a built-in can declare a network need met only with remote use on.
