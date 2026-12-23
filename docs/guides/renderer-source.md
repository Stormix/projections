# Say where a renderer's output comes from

A renderer package's own `renderer.json`, beside its `package.json`, holds the
manifest's fields and says where the renderer's output comes from: built by a
command your own toolchain runs, or already there.

```json
{
  "format": "projections.renderer",
  "version": 0,
  "name": "outline",
  "title": "Outline",
  "handles": [],
  "build": {"command": ["npm", "run", "build"], "output": "dist"}
}
```

```json
{
  "format": "projections.renderer",
  "version": 0,
  "name": "release-notes",
  "title": "Release notes",
  "handles": [],
  "output": "index.html"
}
```

It takes the manifest's fields (`name`, `title`, `handles` and optionally
`comparisonModes`, `accepts`, `nouns` and `nests`, the built-in renderers it
runs nested) and exactly one of:

- `build: {command, output}`: an argv array run in the package's directory,
  never through a shell, and the directory it writes. It's your toolchain,
  whatever it is: `npm run build`, `pnpm --filter renderer build`,
  `make renderer`. Running it runs your code, so it will need trust, as a custom
  extractor does.
- `output`: output that's already there, a directory built some other way or a
  single HTML file for a renderer with nothing to build. Reading it runs
  nothing.

Paths are relative to the file and stay inside the package. The file's schema is
[`renderer-source/v0.json`](../reference/schemas/renderer-source.md).

## Building with Vite

How the renderer builds stays in your build config, where your dev server reads
it too. With Vite, `rendererConfig` reads the manifest's fields from
`renderer.json`, so you name only the view or entry and the rest of the build:

```ts
// vite.config.ts
import {defineConfig} from 'vite'
import {rendererConfig} from '@githubnext/projections-sdk/vite'
export default defineConfig(rendererConfig({view: 'src/view.tsx'}))
```

A renderer without React gives an `entry` of its own, and for JSX `jsx`:
`{importSource: 'preact'}` for a package's automatic JSX runtime, or
`{factory: 'h', fragment: 'Fragment'}` for classic JSX; absent, Vite reads
`tsconfig.json`. `styles` adds plain stylesheets the modules don't import.

The build writes to `build.output` (or a directory `output`), with a
`renderer.json` that has the manifest's fields but not `output` or `build`, so
hosts read the same manifest as before. Pass `{source: 'path/renderer.json'}`
when the file isn't in the current directory.

Keep the manifest's fields (`name`, `title`, `handles`, `comparisonModes`,
`accepts`, `nouns`, `nests`) in `renderer.json`. If you give `rendererConfig`
one as well, the two join field by field: a field only one of them sets is taken
from it, and a field both set must be the same, or the build fails naming the
field and both values. A field never silently replaces the other's, so
`rendererConfig({view, name, title})` keeps the file's `comparisonModes`. Only
`outDir` overrides the file: given, it replaces `build.output` as the output
directory.

## Name the package in the definition

A definition names the package, and the CLI reads its `renderer.json`:

```json
"renderer": {"source": ".github/projections/outline/renderer"}
```

- **`output`** is read from whichever revision is drawn, as a committed bundle
  is, and runs nothing.
- **`build`** runs in the working tree, with trust (`--trust`, or a trusted
  workspace in VS Code), like a custom extractor: from its argv, never through a
  shell, with `PATH`, a fixed locale and time zone, and the variables the
  definition grants (`execution.environment`). The viewer and VS Code run it
  when a view opens the projection and its sources changed since its last build,
  and again on save; `image` and `--html` run it first when its output is
  missing or older than its sources. Projections installs nothing: the command
  uses what you installed, and says what's missing in its own words.

A renderer that's built is drawn only from a build that succeeded: while it
builds, or after its build failed, the viewer says so rather than drawing what
an earlier build left, and images draw with the built-in renderer for the
schema, saying why. Only the working tree is built, so another revision's
renderer that its package builds draws with the built-in renderer, with a note;
`--remote` draws with its CI artifact's renderer instead. A definition's
`{"bundle": "<dir>"}` keeps working as before, and `projections migrate` names a
bundle committed in its package's `dist/` by its package instead, writing the
package's `renderer.json` (with `build` when the package has a build script).
`projections check` validates the package and its output and, with `--trust`,
builds it first; `projections doctor` reports where its output comes from.

Back to [Develop a renderer](develop-a-renderer.md).
