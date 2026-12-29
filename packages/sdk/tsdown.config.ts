import {fileURLToPath} from 'node:url'
import {defineConfig, type UserConfig} from 'tsdown'

// `@githubnext/projections-sdk` is this monorepo's internal renderer workspaces bundled into one package: the SDK
// (`./renderer`, `./renderer/react`, `./vite`), the kit (`./kit`, framework-free, and `./kit/react`), renderer testing
// (`./testing`), the document types (`./schemas`), the extractor helpers (`./extractor`) and the built-in extractors'
// libraries (`./extractors/*`).
// `./renderer` and `./kit` import no React, so a renderer without React installs and builds without it.
// Internal `@githubnext/projections-*` workspaces are bundled, JavaScript and declarations alike, so nothing published
// names them. Third-party packages stay dependencies, so a renderer's own bundle attributes them in its notices
// (`./vite`), and React, Vite and Playwright are peers.
const internal = /^@githubnext\/projections-(?!sdk(?![-\w]))/u
const peers = ['react', 'react-dom', 'vite', '@playwright/test']
const dependencies = ['elkjs', 'lucide', 'messageformat', 'perfect-arrows', 'typebox']
// The kit's layout engine is chosen by the `#layout-engine` import (this package's `imports`): a Web Worker in the
// browser, in-process in Node. The two engines are built as entries of their own.
const layoutEngine = '#layout-engine'
// Third-party data vendored into the SDK (`vendor/linguist`) stays a file of its own beside its license and
// `vendor.json`, so renderer builds attribute it.
const vendored = /[\\/]vendor[\\/]linguist[\\/]languages\.js$/u
// The built-in extractors' libraries (`./extractors/*`) and the TypeScript helper's sources they bundle call the examined
// project's own compiler, loaded at run time, through this module, as the helper bundle does; they never import
// `typescript` itself.
const helperSources = fileURLToPath(new URL('../extractors/typescript-support/src/', import.meta.url))
const extractorLibraries = fileURLToPath(new URL('src/extractors/', import.meta.url))
const repositoryCompiler = `${helperSources}compiler.ts`
// Their declarations still name `typescript`'s types: an optional peer, for the types alone.
const compilerTypes = 'typescript'
// What they import of this package by its public name, kept external, so an extension and the library share one
// instance of it: the runner preloads its own for an extractor it runs with `node`.
const ownPublic = [/^@githubnext\/projections-sdk\/extractor$/u]
// The package `deps.onlyImport` then sees them import, which matches package names.
const ownPackage = '@githubnext/projections-sdk'

const shared = {
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  sourcemap: false,
  hash: false,
  fixedExtension: false,
  treeshake: true,
  tsconfig: 'tsconfig.json',
  publint: false,
  attw: false,
} satisfies UserConfig

export default defineConfig([
  {
    ...shared,
    entry: {
      renderer: 'src/renderer.ts',
      'renderer-react': 'src/renderer-react.ts',
      kit: 'src/kit.ts',
      'kit-react': 'src/kit-react.ts',
      vite: 'src/vite.ts',
      testing: 'src/testing.ts',
      workbench: 'src/workbench.ts',
      schemas: 'src/schemas.ts',
      extractor: 'src/extractor.ts',
      'extractor-options': 'src/extractor/options.ts',
      'extractor-testing': 'src/extractor/testing.ts',
      'extractors/effect-di': 'src/extractors/effect-di.ts',
      'extractors/nestjs-di': 'src/extractors/nestjs-di.ts',
      'extractors/nestjs-routes': 'src/extractors/nestjs-routes.ts',
      'extractors/typescript-public-api': 'src/extractors/typescript-public-api.ts',
    },
    outDir: 'dist',
    clean: true,
    dts: {resolver: 'tsc'},
    outputOptions: {
      // Chunks shared by the entries sit beside them, so the vendored data's relative import resolves from each.
      chunkFileNames: 'shared-[name].js',
      // Shared code is chunked by SDK module, so importing part of `./renderer` loads only what it needs. In
      // particular the React hooks are a chunk of their own, which only `./renderer/react` and `./kit/react` import:
      // React declares no `sideEffects`, so a bundler keeps any `react` import it sees, and a renderer that doesn't use
      // React must not see one.
      codeSplitting: {
        // Each group takes only the modules it names, so no chunk drags in another's dependencies (the SDK modules
        // import no React; the hooks import the SDK).
        includeDependenciesRecursively: false,
        groups: [
          // The React modules: the hooks, the medium's context (`Medium`, `Interactive`) and `ChangeMark`.
          {name: 'react', test: /[\\/]renderers[\\/]sdk[\\/]dist[\\/](react|medium|change-mark)\.js$/u},
          {name: 'languages', test: /[\\/]renderers[\\/]sdk[\\/]dist[\\/]languages\.js$/u},
          // Generated SDK modules (`*.generated.js`) belong to the SDK chunk too. The build's own modules (`./vite`, its
          // entry plugin and its source reading) stay out: they import Node, and the SDK chunk is loaded in browsers.
          {name: 'sdk', test: /[\\/]renderers[\\/]sdk[\\/]dist[\\/](?!(?:vite|vite-entry|source-build)\.js$)[a-z-]+(\.generated)?\.js$/u},
          {name: 'schemas', test: /[\\/]schemas[\\/]dist[\\/].*\.js$/u},
        ],
      },
    },
    deps: {
      alwaysBundle: [internal],
      neverBundle: [...peers, ...dependencies, ...ownPublic, /^react\//u, /^react-dom\//u, /^elkjs\//u, /^node:/u, layoutEngine],
      onlyImport: [...peers, ...dependencies, /^node:/u, layoutEngine, '../vendor/linguist/languages.js', compilerTypes, ownPackage],
      dts: {alwaysBundle: [internal]},
    },
    plugins: [
      {
        name: 'projections-repository-compiler',
        // Before tsdown makes `typescript`, a peer, external.
        resolveId: {
          order: 'pre',
          handler(source, importer) {
            if (source !== 'typescript' || importer === undefined || importer.endsWith('.d.ts')) return null
            return importer.startsWith(helperSources) || importer.startsWith(extractorLibraries) ? repositoryCompiler : null
          },
        },
      },
      {
        name: 'projections-vendored-data',
        resolveId(source, importer) {
          if (importer && source.startsWith('.') && vendored.test(new URL(source, `file://${importer}`).pathname)) {
            return {id: '../vendor/linguist/languages.js', external: 'absolute'}
          }
          return null
        },
      },
    ],
  },
  {
    ...shared,
    entry: {
      'engine/browser': '../renderers/kit/dist/engine/browser.js',
      'engine/node': '../renderers/kit/dist/engine/node.js',
    },
    outDir: 'dist',
    clean: false,
    dts: false,
    deps: {neverBundle: [/^elkjs\//u], onlyImport: ['elkjs']},
  },
])
