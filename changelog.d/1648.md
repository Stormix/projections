---
section: fixes
---

- **`projections extractor view` says when a built-in needs `--trust`, as the reference docs do** (#PR). It read "Runs repository code: yes, so it needs --trust" for every built-in that can run tools, even one such as `kubernetes-resources` whose definition runs none unless it names a Helm chart, which `explore` proposes and a sweep runs without `--trust`. It now reads "Needs --trust: when it runs ecosystem tools or repository code" and says whether the definition it prints does. `projections extractor list` and the `describe_part` tool say it the same way.
