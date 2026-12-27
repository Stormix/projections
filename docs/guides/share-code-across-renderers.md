# Share code across renderers

When a repository has several custom renderers that draw the same chips, facts
or model helpers, keep them in one npm workspace with a shared package beside
them. `projections init --renderer custom` scaffolds one standalone renderer
package; this layout is one you set up by hand from there:

```text
.github/projections/renderers/
  package.json            the workspace: its members and the shared dependencies
  package-lock.json
  shared/
    package.json          {"name": "@my-renderers/shared", "exports": {".": "./src/index.ts"}}
    src/index.ts
  turn-cost/
    package.json          depends on "@my-renderers/shared": "*"
    renderer.json         its manifest, and build: {command, output}
    vite.config.ts
    src/view.tsx          imports from '@my-renderers/shared'
    dist/                 what its build writes, not committed
  blast-radius/
    …
```

The workspace's `package.json` lists the members and holds the dependencies they
all use, `@githubnext/projections-sdk`, React and Vite among them, which npm
installs once at the workspace's root:

```json
{
  "private": true,
  "workspaces": ["shared", "turn-cost", "blast-radius"],
  "scripts": {"build": "npm run build --workspaces --if-present"},
  "dependencies": {
    "@githubnext/projections-sdk": "https://github.com/githubnext/projections/releases/download/v0.2.0/githubnext-projections-sdk-0.2.0.tgz",
    "react": "^19.1.0",
    "react-dom": "^19.1.0"
  },
  "devDependencies": {"typescript": "^5.9.3", "vite": "^7.1.0"}
}
```

The shared package exports its TypeScript sources directly (no build of its
own): each renderer's Vite build bundles what it imports. Each definition lists
in its renderer's `sources`, beside the renderer's own files, everything else
its bundle is built from: the shared package's sources and manifest, and the
workspace's manifest and lockfile, whose hoisted versions every renderer builds
with. A change to any of them then counts as a change to every renderer that
uses it: the viewer and VS Code rebuild those renderers when you save it, and a
comparison says when the other revision changed it.

```json
"renderer": {
  "source": ".github/projections/renderers/turn-cost",
  "sources": [
    ".github/projections/renderers/turn-cost/src",
    ".github/projections/renderers/turn-cost/package.json",
    ".github/projections/renderers/turn-cost/renderer.json",
    ".github/projections/renderers/turn-cost/vite.config.ts",
    ".github/projections/renderers/shared/src",
    ".github/projections/renderers/shared/package.json",
    ".github/projections/renderers/package.json",
    ".github/projections/renderers/package-lock.json"
  ]
}
```

Run `npm install` (or `npm ci`) once at the workspace's root, locally and in CI,
then build each renderer from its own folder or all of them from the root. The
viewer's live rebuild finds the hoisted dependencies there too.

Back to [Develop a renderer](develop-a-renderer.md).
