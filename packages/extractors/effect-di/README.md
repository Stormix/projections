---
description: Static extraction of Effect service wiring and Layers.
---

# Effect dependency injection extractor

The native wrapper registers `effect-di` and runs the bundled TypeScript helper.
The helper uses the application's installed compiler and Effect declarations to
produce `architecture/v0` with the `dependency-injection/v0` vocabulary. It
reads Effect 3 and Effect 4, choosing the rules for each project from the major
of the `effect` package that project resolves.

See the [extractor guide](../../../docs/builtins/extractors/effect-di.md) for
supported wiring, setup, and static-analysis boundaries.

## Extending

effect-di is built from its public, typed library,
`@githubnext/projections-sdk/extractors/effect-di`, which composes named stages
with the SDK's
[stage primitives](../../sdk/README.md#composing-extractor-libraries). The
built-in is `defaults(options)` run over `analyze()`: its entry,
[`src/effect.ts`](src/effect.ts), which the TypeScript helper runs, imports only
that library. A team composes its own convention on top in a custom extractor,
without forking or patching the built-in.

- **Options.** `options(definition)` reads the definition's inputs once into
  `Options` (`tsconfig`); `run` and `extract` give them to `compose`.
  `analyze(context, options)` checks options it's given as the inputs are
  (`checkOptions`) before it reads anything, and reads the project through a
  request with them in place of the definition's (`withOptions`).
- **Facts.** `analyze(context)` reads the project once with its own compiler
  (`analysis.compiler`): the tags it declares (`analysis.tags`), each
  `Effect.provide` (`analysis.provisions`) and each named Layer nothing else
  provides (`analysis.layers`), with the Layers each builds and how often it
  runs.
- **Stages.** `defaults(options)` is `effect-di/services`
  (`EFFECT_DI.SERVICES`), then `effect-di/provisions` (`EFFECT_DI.PROVISIONS`),
  then `effect-di/layers` (`EFFECT_DI.LAYERS`), each made by its factory:
  `services()`, `provisions()` and `layers()`. Put a stage of your own before or
  after one of them, or replace or remove one, with `before`, `after`, `replace`
  and `without`.
- **Helpers.** `declare(context, tag)` and
  `service(context, checker, type, site)` return a service's ID, drawing it the
  first time; `register(context, root)` draws what a root builds.
- **Identity.** The built-in's IDs start with `service:` (registrations are
  under their service) and `implementation:`. Draw your items in a namespace of
  your own with `context.graph.draw`; the library rejects the built-in's.

Here the shop's services name the store each owns in a static `store` on the tag
class, and the extension draws each store beside the built-in's items:

```ts
import {declare, defaults, EFFECT_DI, type EffectStage, run} from '@githubnext/projections-sdk/extractors/effect-di'

const stores: EffectStage = {
  name: 'shop/stores',
  run(context) {
    const ts = context.analysis.compiler
    for (const tag of context.analysis.tags) {
      if (!ts.isClassDeclaration(tag.node)) continue
      const member = tag.node.members.find(item => ts.isPropertyDeclaration(item) && item.name.getText() === 'store')
      const name = member && ts.isPropertyDeclaration(member) && member.initializer
      if (!name || !ts.isStringLiteral(name)) continue
      context.graph.draw({id: `store:${name.text}`, kind: 'store', label: name.text, data: {name: name.text}})
      context.graph.connect({kind: 'ownsStore', from: declare(context, tag), to: `store:${name.text}`})
    }
  },
}

await run(options => defaults(options).after(EFFECT_DI.SERVICES, stores))
```

Declare the script and its sources as a custom extractor run with `node`, with
the SDK and `typescript` installed. Like the built-in, `run` returns an empty,
absent extraction when a declared `inputs.tsconfig` is missing from the examined
revision, so comparisons can add or remove a project. Invalid configuration that
is present remains a failure. Failure reports keep the underlying reason as a
bounded, one-line summary and preserve its located diagnostic; stage context and
the complete explanation go to stderr.

Its extraction keeps every item effect-di draws and adds `store:orders` with
`ownsStore` from `service:shop%2FOrders`.
[`stores.ts`](../../sdk/test/effect-di/stores.ts) is a fuller version, and
[`effect-di.test.ts`](../../sdk/test/effect-di.test.ts) checks it with the
conformance harness: it keeps the built-in's extraction and adds only its own
items.
