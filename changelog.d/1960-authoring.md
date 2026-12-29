---
section: authoring
---

- **Add your team's conventions to `nestjs-routes` in TypeScript** (#1960). It's built from the SDK's public `@githubnext/projections-sdk/extractors/nestjs-routes` library: its TypeScript scanner (`scan`, `tokenize`), controller model (`controllerWith`, `Nest`) and the built-in's named stages (`files`, `scan`, `controllers`, `values`, `applications`, `routes`, `entities`), each from a factory, composed by `defaults(options)`. A convention, such as a controller decorator of your own, is a stage composed on top in a small Node.js script that `run` runs as a custom extractor, reading files alone. As every custom command, it runs with `--trust`, which the built-in itself doesn't need. See [Extending](packages/extractors/nestjs-routes/README.md#extending).
