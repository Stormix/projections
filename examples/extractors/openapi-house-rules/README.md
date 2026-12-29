---
description: A Starlark script that composes the built-in openapi-spec with a team's house rules (experimental)
---

# OpenAPI house rules

> **Experimental.** [Starlark scripts](../../../docs/guides/starlark-scripts.md)
> are an experiment, and what a script can call may change in any release.

A team's house rules for its OpenAPI document, written as a
[Starlark script](../../../docs/guides/starlark-scripts.md) on top of the
built-in [`openapi-spec`](../../../packages/extractors/openapi-spec/README.md):
no Rust, no build, no process of its own. [`extract.star`](extract.star):

- leaves out operations marked `x-internal: true` and those under `/admin`,
  unless `inputs.includeInternal` is `true`;
- adds a `team` attribute to each operation from its `team:` tag
  (`inputs.teamPrefix` changes the prefix);
- warns about a `DELETE` anyone may call, at the line of the document that
  declares it.

It does so with one stage of its own, `acme/house-rules`, after the built-in's
`openapi-spec/operations`; every other declaration is the built-in's, under the
same IDs.

## Use it

Copy [`extract.star`](extract.star) to
`.github/projections/public-api/extract.star`, and add the definition beside it,
[`projection.json`](projection.json):

```json
{
  "id": "public-api",
  "title": "Public API",
  "extractor": {"builtin": "openapi-spec", "script": ".github/projections/public-api/extract.star"},
  "renderer": "api",
  "inputs": {"document": "openapi.yaml", "includeInternal": false}
}
```

The script's path is relative to the project, not to the definition, like a
custom extractor's program. So `projection.json` is written for the place it's
copied to, and doesn't run from this folder as it stands.

Like any custom extractor, it runs only with `--trust`:

```sh
projections check -p public-api --trust
```

[`openapi.yaml`](openapi.yaml) is a small document to try it on: `listPets` and
`deletePet` stay, `deletePet` names the `catalog` team and warns because its own
`security: []` lets anyone call it, and `placeOrder` and `reindex` are left out.
`openapi-spec`'s
[`tests/script.rs`](../../../packages/extractors/openapi-spec/tests/script.rs)
runs the script on it.
