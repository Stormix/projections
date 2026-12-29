// Bundles the Node extractor helper into one self-contained file. At run time it
// needs only Node.js built-ins plus the examined repository's own `typescript`
// installation; it never resolves packages next to itself.
import {build} from 'esbuild'
import {rm} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const compiler = path.join(root, 'src/compiler.ts')
// The entries of effect-di, nestjs-di, nestjs-routes and typescript-public-api (packages/extractors/<id>/src) and the libraries they compose, the SDK's
// source with the SDK's pipeline primitives they build on: first-party sources with no imports at run time but this
// package's own.
const sdk = path.join(root, '../../sdk/src')
const libraries = ['effect-di', 'nestjs-di', 'nestjs-routes', 'typescript-public-api']
const bundled = [
  ...libraries.flatMap(id => [path.join(root, `../${id}/src`) + path.sep, path.join(sdk, `extractors/${id}`) + path.sep]),
  path.join(sdk, 'extractors/turns.ts'),
  path.join(sdk, 'extractor/pipeline.ts'),
  // The record of the failures the pipeline raises for its stages, which a failure's summary reads.
  path.join(sdk, 'extractor/stage-failure.ts'),
  path.join(sdk, 'extractor/json.ts'),
  path.join(sdk, 'extractor/names.ts'),
  // The shared messages the pipeline primitives say, and the contract they come from.
  path.join(sdk, 'extractor/messages.ts'),
  path.join(sdk, 'extractor/constants/contract.generated.ts'),
  // The SDK's request, which nestjs-routes reads the revision through (from a directory, or from Git objects), and what
  // it is built of.
  path.join(sdk, 'extractor.ts'),
  path.join(sdk, 'extractor') + path.sep,
]
// What the entries import by their public names, bundled from source as the SDK publishes them.
const published = {
  ...Object.fromEntries(
    libraries.map(id => [`@githubnext/projections-sdk/extractors/${id}`, path.join(sdk, `extractors/${id}/library.ts`)]),
  ),
  '@githubnext/projections-sdk/extractor': path.join(sdk, 'extractor.ts'),
}
const outfile = path.join(root, 'dist/extractor.mjs')
await rm(path.join(root, 'dist'), {recursive: true, force: true})
const result = await build({
  entryPoints: [path.join(root, 'src/worker.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  // The helper runs on the examined project's Node.js, not on Projections' own.
  target: 'node20',
  metafile: true,
  legalComments: 'none',
  logLevel: 'warning',
  banner: {
    js: "// Projections Node extractor helper. Copyright GitHub, Inc. MIT License.\n// Requires Node.js 20+ and the examined repository's own `typescript` (5.x/6.x) package.",
  },
  plugins: [
    {
      name: 'repository-typescript',
      setup(context) {
        // Every compiler call goes through the repository's installation, loaded at run time.
        // eslint-disable-next-line regexp/require-unicode-regexp -- esbuild runs plugin filters in Go's regexp engine, which has no u flag.
        context.onResolve({filter: /^typescript$/}, () => ({path: compiler}))
        // eslint-disable-next-line regexp/require-unicode-regexp -- esbuild runs plugin filters in Go's regexp engine, which has no u flag.
        context.onResolve({filter: /^@githubnext\/projections-sdk\//}, ({path: specifier}) => {
          const resolved = published[specifier]
          if (resolved) return {path: resolved}
          throw new Error(`The extractor helper bundles only ${Object.keys(published).join(', ')} of the SDK, not ${specifier}`)
        })
      },
    },
  ],
})
const inputs = Object.keys(result.metafile.inputs)
// Metafile paths are relative to the working directory esbuild ran in.
const own = input => {
  const file = path.resolve(input)
  return [path.join(root, 'src') + path.sep, ...bundled].some(prefix => file === prefix || file.startsWith(prefix))
}
const foreign = inputs.filter(input => !own(input))
if (foreign.length) throw new Error(`The extractor helper must bundle only its own sources, not ${foreign.join(', ')}`)
const output = result.metafile.outputs[path.relative(process.cwd(), outfile)] ?? Object.values(result.metafile.outputs)[0]
const external = output.imports.filter(item => item.external && !item.path.startsWith('node:'))
if (external.length) {
  throw new Error(`The extractor helper may import only Node.js built-ins, not ${external.map(item => item.path).join(', ')}`)
}
