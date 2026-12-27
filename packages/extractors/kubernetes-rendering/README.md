---
description: "Renders Kubernetes manifests with the user's own Helm or Kustomize, for the extractors that read them"
---

# Kubernetes rendering

`projections-extractor-kubernetes-rendering` is a public library shared by
[`kubernetes-resources`](../kubernetes-resources/README.md) and
[`tetragon-policies`](../tetragon-policies/README.md); it registers no extractor
itself. It renders manifests with the user's own tool:

- `helm_template` runs `helm template --include-crds` on the chart `inputs.helm`
  names, with the values files the revision has (a glob gives each file it
  matches, in path order).
- `kustomize_build` runs `kustomize build` on the directory `inputs.kustomize`
  names.

Both run without a shell, in the examined revision, and only with trust, because
Helm post-renderers and Kustomize plugins run code. Neither installs anything.
Each returns nothing for a revision without the chart or kustomization.

When a chart's `charts/` directory lacks dependencies its `Chart.yaml` lists
(`needs` says which), `helm dependency build` puts them there first, as
`Chart.lock` pins them. Helm fetches every dependency from a repository again
when it builds, so a chart that lists one is built only when the run allows the
network (`Context::network_allowed`), which `helm_network` declares needs
`--remote`; one whose dependencies are all `file://` is built without it.
Otherwise it fails, naming the dependencies and `--remote` (`advice` says the
same for `projections doctor` and `explore`). Helm is told only the HTTP
repositories the dependencies name. In the working tree it builds in place only
when a lock pins them and Git ignores every archive it writes or replaces, and
otherwise in a copy of the chart, so the working tree is never changed. A fetch
is said on stderr before it starts and as a warning after it.

`Rendered::again` runs the same command once more, so an extractor can tell what
a chart makes up on each render, such as a random password, from what the
revision says.

`helm_program`, `kustomize_program`, `helm_network` and `relevance` describe
what the inputs run, what they reach over the network and which files change the
result.

## Tests

The extractors that use it test it, with a stand-in tool:

```sh
cargo test -p projections-extractor-tetragon-policies -p projections-extractor-kubernetes-resources
```
