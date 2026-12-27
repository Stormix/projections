import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, resolve as resolvePath} from 'node:path'
import test from 'node:test'
import {build, createServer} from 'vite'
import {
  rendererConfig,
  rendererDevContentSecurityPolicy,
  rendererDevServerFile,
  rendererDevServerPlugin,
  rendererEntryId,
  rendererEntrySource,
  rendererSourceOptions,
  parseRendererSource,
} from '../dist/vite.js'
import {rendererMetaContentSecurityPolicy} from '../dist/protocol.js'

test('a development page keeps the renderer policy, adding only its server and a local probe', () => {
  const policy = rendererDevContentSecurityPolicy('http://localhost:5173')
  const directives = Object.fromEntries(policy.split('; ').map(directive => [directive.split(' ')[0], directive]))
  const bundle = Object.fromEntries(rendererMetaContentSecurityPolicy.split('; ').map(directive => [directive.split(' ')[0], directive]))
  assert.deepEqual(Object.keys(directives), Object.keys(bundle))
  assert.equal(directives['connect-src'], 'connect-src http://localhost:5173 ws://localhost:5173')
  assert.equal(directives['script-src'], `${bundle['script-src']} http://localhost:5173 http://127.0.0.1:* http://localhost:*`)
  assert.equal(directives['style-src'], `${bundle['style-src']} http://localhost:5173`)
  for (const name of ['default-src', 'object-src', 'frame-src', 'base-uri', 'form-action', 'worker-src']) {
    assert.equal(directives[name], bundle[name])
  }
  assert.ok(!policy.includes('sandbox'), 'the host frame applies the sandbox')
})

test('the development server accepts sandboxed frames and loopback pages only, and finds dependencies at startup', () => {
  const plugin = rendererDevServerPlugin({entry: 'src/main.tsx', name: 'flags', title: 'Flags'})
  assert.equal(plugin.apply, 'serve')
  const config = plugin.config()
  const [loopback, opaque] = config.server.cors.origin
  assert.equal(opaque, 'null')
  assert.ok(loopback.test('http://localhost:5173') && loopback.test('http://127.0.0.1:4000'))
  assert.ok(!loopback.test('https://example.com') && !loopback.test('http://localhost.example.com'))
  assert.deepEqual(config.optimizeDeps.entries, ['src/main.tsx'])
  assert.equal(rendererDevServerFile, 'node_modules/.projections/renderer-dev-server.json')
})

test('a renderer config takes a view or an entry, and capabilities only for a view', () => {
  const base = {name: 'flags', title: 'Flags'}
  assert.throws(() => rendererConfig(base), /needs a view/u)
  // Without a renderer.json, the config gives the whole manifest: a missing title fails here, not in the bundle.
  assert.throws(() => rendererConfig({name: 'flags', view: 'src/view.tsx'}), /needs a name and a title, or a renderer\.json/u)
  assert.throws(() => rendererConfig({title: 'Flags', view: 'src/view.tsx'}), /needs a name and a title, or a renderer\.json/u)
  assert.throws(() => rendererConfig({...base, view: 'src/view.tsx', entry: 'src/main.tsx'}), /not both/u)
  assert.throws(
    () => rendererConfig({...base, entry: 'src/main.tsx', changeHighlighting: 'none'}),
    /declares its capabilities to mountRenderer/u,
  )
  const config = rendererConfig({...base, view: 'src/view.tsx'})
  assert.equal(config.build.lib.entry, rendererEntryId)
  assert.equal(config.build.rollupOptions.input, rendererEntryId)
  assert.deepEqual(
    config.plugins.map(plugin => plugin.name),
    [
      'projections-renderer-own-config',
      'projections-renderer-style-lint',
      'projections-renderer-entry',
      'projections-renderer-bundle',
      'projections-renderer-dev-server',
    ],
  )
  const server = rendererDevServerPlugin({...base, view: 'src/view.tsx'}).config()
  assert.deepEqual(server.optimizeDeps.entries, ['src/view.tsx'])
  assert.deepEqual(
    server.optimizeDeps.include,
    ['@githubnext/projections-sdk/kit/react'],
    "the generated entry imports the kit's React entry",
  )
})

test('the generated entry mounts the view with the capabilities the config declares', () => {
  const source = rendererEntrySource('/repo/src/view.tsx', {
    name: 'flags',
    title: 'Flags',
    comparisonModes: ['diff', 'side-by-side'],
    capabilities: {drawsRelationships: false},
    accepts: [{schema: 'graph'}],
  })
  assert.match(source, /^import "@githubnext\/projections-sdk\/kit\/react\.css"$/mu)
  assert.match(source, /^import \{mountRenderer\} from "@githubnext\/projections-sdk\/kit\/react"$/mu)
  assert.match(source, /^import \* as view from "\/repo\/src\/view\.tsx"$/mu)
  assert.match(source, /= \{\.\.\.view\}\nconst component = View \?\? fallback$/mu)
  assert.match(source, /accepts: \[\{"schema":"graph"\}\]/u)
  assert.match(
    source,
    /capabilities: \{"drawsRelationships":false,"changeHighlighting":"supported","comparisonModes":\["diff","side-by-side"\]\}/u,
  )
  assert.match(source, /import\.meta\.hot\.dispose\(\(\) => renderer\.unmount\(\)\)/u)
})

/** A renderer package whose kit is a stub that records how it was mounted. */
function stubRenderer(files) {
  // Vite serves modules under a root reached through a symbolic link (macOS's /var) untransformed, and refuses a
  // Windows 8.3 short name (RUNNER~1 in a runner's temporary directory): the native realpath is the long one.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'projections-vite-')))
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), {recursive: true})
    writeFileSync(join(root, path), text)
  }
  write(
    'kit/react.js',
    'export function mountRenderer(component, options) { globalThis.mounted = {component, options}; return {unmount() {}} }\n',
  )
  write('kit/react.css', '.pk { display: block }\n')
  for (const [path, text] of Object.entries(files)) write(path, text)
  return root
}

test('the development server serves an edit written straight after another, as an undo is', async () => {
  const root = stubRenderer({'src/view.js': 'export const label = "Payments"\n'})
  const view = join(root, 'src/view.js')
  const server = await createServer({
    ...rendererConfig({name: 'flags', title: 'Flags', view: 'src/view.js', kit: join(root, 'kit').replaceAll('\\', '/')}),
    root,
    configFile: false,
    logLevel: 'silent',
  })
  try {
    await server.listen(0)
    const served = async () => (await fetch(`${server.resolvedUrls.local[0]}src/view.js`)).text()
    assert.match(await served(), /"Payments"/u)
    while (!server.watcher.getWatched()[dirname(view)]?.includes('view.js')) {
      await new Promise(resolve => {
        setTimeout(resolve, 10)
      })
    }
    const changed = () =>
      new Promise((resolve, reject) => {
        const missed = setTimeout(() => reject(new Error('The development server missed a write to the view')), 5_000)
        server.watcher.once('change', () => resolve(clearTimeout(missed)))
      })
    let change = changed()
    writeFileSync(view, 'export const label = "PAYMENTS"\n')
    await change
    assert.match(await served(), /"PAYMENTS"/u)
    // Within the 50 ms after a change in which Vite's watcher reports no other change to the file by default.
    change = changed()
    writeFileSync(view, 'export const label = "Payments"\n')
    await change
    assert.match(await served(), /"Payments"/u)
  } finally {
    await server.close()
    rmSync(root, {recursive: true, force: true})
  }
})

test('a view builds into the bundle with renderer.json from the same config', async () => {
  const root = stubRenderer({
    'src/view.js': 'export const options = {nouns: {a: false}}\nexport default function View() { return "view" }\n',
  })
  try {
    const config = rendererConfig({
      view: 'src/view.js',
      name: 'flags',
      title: 'Flags',
      comparisonModes: ['diff', 'side-by-side'],
      kit: join(root, 'kit').replaceAll('\\', '/'),
    })
    await build({...config, root, configFile: false, logLevel: 'silent'})
    const html = readFileSync(join(root, 'dist/index.html'), 'utf8')
    assert.match(html, /\.pk\s*\{\s*display:\s*block/u, "the kit's styles are inlined")
    // The bundle records the SDK that built it, as the renderer frame contract says and the drawn-reported check reads.
    const {version} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    assert.ok(html.includes(`<meta name="projections-renderer-sdk" content="${version}">`), 'the SDK version is recorded')
    const script = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'))
    // eslint-disable-next-line no-new-func -- Runs the built bundle's script, as the renderer document would.
    new Function(script)()
    const {component, options} = globalThis.mounted
    assert.equal(component(), 'view', 'the default export')
    assert.deepEqual(options, {
      nouns: {a: false},
      name: 'flags',
      capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff', 'side-by-side']},
    })
    const manifest = JSON.parse(readFileSync(join(root, 'dist/renderer.json'), 'utf8'))
    assert.deepEqual(manifest.comparisonModes, ['diff', 'side-by-side'])
  } finally {
    delete globalThis.mounted
    rmSync(root, {recursive: true, force: true})
  }
})

test("a renderer's declared nouns go into renderer.json and, unless its view words kinds itself, to the kit", async () => {
  const nouns = JSON.parse(
    '{"service": {"singular": "service", "plural": "services"}, "relationships:contains": false, "__proto__": false}',
  )
  const root = stubRenderer({'src/view.js': 'export default function View() { return "view" }\n'})
  try {
    const kit = join(root, 'kit').replaceAll('\\', '/')
    await build({
      ...rendererConfig({view: 'src/view.js', name: 'nouns', title: 'Nouns', nouns, kit}),
      root,
      configFile: false,
      logLevel: 'silent',
    })
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'dist/renderer.json'), 'utf8')).nouns, nouns)
    const html = readFileSync(join(root, 'dist/index.html'), 'utf8')
    // eslint-disable-next-line no-new-func -- Runs the built bundle's script, as the renderer document would.
    new Function(html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>')))()
    assert.deepEqual(globalThis.mounted.options.nouns, nouns)
    // A kind named `__proto__` reaches the kit as an entry, never as the nouns' prototype.
    assert.equal(Object.hasOwn(globalThis.mounted.options.nouns, '__proto__'), true)
    assert.throws(
      () => rendererConfig({view: 'src/view.js', name: 'nouns', title: 'Nouns', nouns: {service: {singular: 'service'}}}),
      /nouns/u,
    )
  } finally {
    delete globalThis.mounted
    rmSync(root, {recursive: true, force: true})
  }
})

test("a renderer inside a repository builds with its own PostCSS configuration, never the repository's", async () => {
  // The repository's root configures PostCSS with a plugin it installs and the renderer doesn't, as Tailwind is.
  const repository = stubRenderer({
    'postcss.config.cjs': "module.exports = {plugins: {'projections-missing-postcss-plugin': {}}}\n",
    'package.json': '{"postcss": {"plugins": {"projections-missing-postcss-plugin": {}}}}\n',
  })
  const root = join(repository, '.github/projections/flags/renderer')
  mkdirSync(join(root, 'src'), {recursive: true})
  writeFileSync(join(root, 'src/view.js'), 'export default function View() { return "view" }\n')
  const kit = join(repository, 'kit').replaceAll('\\', '/')
  const options = {view: 'src/view.js', name: 'flags', title: 'Flags', kit}
  try {
    await build({...rendererConfig(options), root, configFile: false, logLevel: 'silent'})
    assert.match(readFileSync(join(root, 'dist/index.html'), 'utf8'), /\.pk\s*\{\s*display:\s*block/u)
    // An empty configuration file of any name, or a package.json field that is null, configures nothing: the search
    // stays stopped.
    for (const name of ['.postcssrc', '.postcssrc.cjs', 'postcss.config.cjs']) writeFileSync(join(root, name), '  \n')
    writeFileSync(join(root, 'package.json'), '{"postcss": null}\n')
    await build({...rendererConfig(options), root, configFile: false, logLevel: 'silent'})
    for (const name of ['.postcssrc', '.postcssrc.cjs', 'postcss.config.cjs']) rmSync(join(root, name))
    rmSync(join(root, 'package.json'))
    // Its own configuration still applies.
    writeFileSync(
      join(root, 'postcss.config.cjs'),
      "module.exports = {plugins: [{postcssPlugin: 'own', Declaration: {display: declaration => { declaration.value = 'flex' }}}]}\n",
    )
    await build({...rendererConfig(options), root, configFile: false, logLevel: 'silent'})
    assert.match(readFileSync(join(root, 'dist/index.html'), 'utf8'), /\.pk\s*\{\s*display:\s*flex/u)
  } finally {
    delete globalThis.mounted
    rmSync(repository, {recursive: true, force: true})
  }
})

test('a missing view fails the build, naming it', async () => {
  const root = stubRenderer({})
  try {
    const config = rendererConfig({view: 'src/view.tsx', name: 'flags', title: 'Flags', kit: join(root, 'kit')})
    await assert.rejects(build({...config, root, configFile: false, logLevel: 'silent'}), /view src\/view\.tsx doesn't exist/u)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test('the development server serves the generated entry, and makes a mounting entry accept hot updates', async () => {
  const root = stubRenderer({
    'src/view.js': 'export function View() { return null }\n',
    'src/main.js': "import {mountRenderer} from '../kit/react.js'\nmountRenderer(() => null, {name: 'flags', capabilities: {}})\n",
    'src/hot.js':
      "import {mountRenderer} from '../kit/react.js'\nmountRenderer(() => null, {name: 'flags', capabilities: {}})\nimport.meta.hot?.accept()\n",
  })
  const serve = async options => {
    const server = await createServer({
      ...rendererConfig({name: 'flags', title: 'Flags', ...options}),
      root,
      configFile: false,
      logLevel: 'silent',
    })
    await server.listen(0)
    const origin = server.resolvedUrls.local[0].replace(/\/$/u, '')
    const text = async path => (await fetch(`${origin}${path}`)).text()
    return {server, text}
  }
  try {
    const generated = await serve({view: 'src/view.js', kit: join(root, 'kit').replaceAll('\\', '/'), nests: ['graph']})
    try {
      // The manifest a development server serves is the one the build writes, declarations included.
      assert.deepEqual(JSON.parse(await generated.text('/__projections/renderer.json')), {
        format: 'projections.renderer',
        version: 0,
        name: 'flags',
        title: 'Flags',
        handles: [],
        nests: ['graph'],
      })
      const page = await generated.text('/')
      // The renderer starts once a local Inspector's check probe has loaded, so the probe listens before the renderer
      // says it's ready.
      assert.match(
        page,
        /<script type="module">await window\.projectionsDevProbeLoaded;await import\("\/@id\/__x00__virtual:projections-renderer-entry"\)<\/script>/u,
      )
      assert.match(page, /s\.onload=s\.onerror=function\(\)\{done\(\)\}/u)
      const entry = await generated.text('/@id/__x00__virtual:projections-renderer-entry')
      assert.match(entry, /src\/view\.js/u)
      assert.match(entry, /mountRenderer\(component/u)
      assert.match(entry, /import\.meta\.hot\.accept\(\)/u)
    } finally {
      await generated.server.close()
    }
    const own = await serve({entry: 'src/main.js'})
    try {
      assert.match(await own.text('/src/main.js'), /if \(import\.meta\.hot\) import\.meta\.hot\.accept\(\)/u)
      const hot = await own.text('/src/hot.js')
      assert.equal(hot.match(/import\.meta\.hot/gu).length, 2, "Vite's hot context and the accept, nothing added")
    } finally {
      await own.server.close()
    }
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("a renderer's source renderer.json gives the manifest and where the output goes; the build comes from code", async () => {
  // No framework at all: classic JSX with the renderer's own factory and a stylesheet it doesn't import, declared in code.
  const root = stubRenderer({
    'renderer/renderer.json': JSON.stringify({
      format: 'projections.renderer',
      version: 0,
      name: 'outline',
      title: 'Outline',
      handles: [],
      comparisonModes: ['side-by-side'],
      nests: ['graph'],
      build: {command: ['npm', 'run', 'build'], output: 'out'},
    }),
    'renderer/src/outline.css': '.outline { color: rebeccapurple }\n',
    'renderer/src/main.jsx': [
      'const Fragment = Symbol("fragment")',
      'function h(tag, props, ...children) { return {tag, props, children} }',
      'globalThis.drawn = <><div class="outline">Payments</div></>',
      '',
    ].join('\n'),
  })
  try {
    const config = rendererConfig({
      source: join(root, 'renderer/renderer.json'),
      entry: 'src/main.jsx',
      jsx: {factory: 'h', fragment: 'Fragment'},
      styles: ['src/outline.css'],
    })
    await build({...config, root: join(root, 'renderer'), configFile: false, logLevel: 'silent'})
    // The build writes where the source's build.output says, which is where the CLI reads it.
    const html = readFileSync(join(root, 'renderer/out/index.html'), 'utf8')
    assert.match(html, /\.outline\s*\{\s*color:\s*(?:#639|rebeccapurple)/u, 'the declared stylesheet is inlined')
    // eslint-disable-next-line no-new-func -- Runs the built bundle's script, as the renderer document would.
    new Function(html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>')))()
    assert.equal(globalThis.drawn.children[0].tag, 'div', 'JSX compiled with the declared factory')
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'renderer/out/renderer.json'), 'utf8')), {
      format: 'projections.renderer',
      version: 0,
      name: 'outline',
      title: 'Outline',
      handles: [],
      comparisonModes: ['side-by-side'],
      nests: ['graph'],
    })
  } finally {
    delete globalThis.drawn
    rmSync(root, {recursive: true, force: true})
  }
})

test("manifest fields given to rendererConfig join the package's renderer.json; one set differently in both fails", async () => {
  const source = {
    format: 'projections.renderer',
    version: 0,
    name: 'messages',
    title: 'Messages',
    handles: [],
    comparisonModes: ['diff', 'side-by-side'],
    build: {command: ['npm', 'run', 'build'], output: 'dist'},
  }
  const root = stubRenderer({'renderer.json': JSON.stringify(source), 'src/main.js': 'globalThis.drawn = true\n'})
  const directory = process.cwd()
  try {
    // As `vite build` runs it, from the package: the default `renderer.json` is read even when code gives a name.
    process.chdir(root)
    const config = rendererConfig({entry: 'src/main.js', name: 'messages', title: 'Messages'})
    await build({...config, root, configFile: false, logLevel: 'silent'})
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'dist/renderer.json'), 'utf8')), {
      format: 'projections.renderer',
      version: 0,
      name: 'messages',
      title: 'Messages',
      handles: [],
      comparisonModes: ['diff', 'side-by-side'],
    })
    // A name without a title takes the title from renderer.json.
    await build({...rendererConfig({entry: 'src/main.js', name: 'messages', outDir: 'named'}), root, configFile: false, logLevel: 'silent'})
    const named = JSON.parse(readFileSync(join(root, 'named/renderer.json'), 'utf8'))
    assert.deepEqual([named.name, named.title, named.comparisonModes], ['messages', 'Messages', ['diff', 'side-by-side']])
    assert.match(readFileSync(join(root, 'named/index.html'), 'utf8'), /<title>Messages<\/title>/u)
    // A field only code gives joins the source's; one set in both must agree.
    const nests = rendererSourceOptions(source, 'renderer.json', {entry: 'src/main.js', nests: ['graph']})
    assert.deepEqual([nests.title, nests.comparisonModes, nests.nests], ['Messages', ['diff', 'side-by-side'], ['graph']])
    // The same nouns in another order agree, even for keys a locale compares equal.
    const accent = {singular: 'accent', plural: 'accents'}
    const mark = {singular: 'mark', plural: 'marks'}
    const nouns = {'\u00e9': accent, 'e\u0301': mark}
    const reordered = {'e\u0301': mark, '\u00e9': accent}
    assert.deepEqual(rendererSourceOptions({...source, nouns}, 'renderer.json', {entry: 'src/main.js', nouns: reordered}).nouns, nouns)
    assert.throws(
      () => rendererConfig({entry: 'src/main.js', name: 'messages', title: 'Kit messages'}),
      /title differs: rendererConfig gives "Kit messages", renderer\.json gives "Messages"/u,
    )
    assert.throws(() => rendererConfig({entry: 'src/main.js', comparisonModes: ['side-by-side', 'diff']}), /comparisonModes differs/u)
  } finally {
    process.chdir(directory)
    rmSync(root, {recursive: true, force: true})
  }
})

test("a source's manifest fields join the build options from code, and its output sets the output directory", () => {
  const manifest = {format: 'projections.renderer', version: 0, name: 'flags', title: 'Flags', handles: [], nests: ['graph']}
  const code = {view: 'src/view.tsx', jsx: {importSource: 'react'}, changeHighlighting: 'none', capabilities: {drawsRelationships: true}}
  const file = '/repo/renderer/renderer.json'
  const built = rendererSourceOptions({...manifest, build: {command: ['npm', 'run', 'build'], output: 'dist/renderer'}}, file, code)
  assert.deepEqual(built, {
    ...code,
    name: 'flags',
    title: 'Flags',
    handles: [],
    nests: ['graph'],
    outDir: resolvePath('/repo/renderer/dist/renderer').replaceAll('\\', '/'),
  })
  assert.deepEqual(rendererConfig(built).esbuild, {jsx: 'automatic', jsxImportSource: 'react'})
  // A directory `output` is where the team's build writes too; a single HTML file isn't built, so Vite keeps `dist`.
  assert.equal(
    rendererSourceOptions({...manifest, output: 'site'}, file, code).outDir,
    resolvePath('/repo/renderer/site').replaceAll('\\', '/'),
  )
  assert.equal(rendererSourceOptions({...manifest, output: 'index.html'}, file, code).outDir, undefined)
  // `build.output` is always a directory, whatever its name.
  const named = rendererSourceOptions({...manifest, build: {command: ['make'], output: 'out.html'}}, file, code)
  assert.equal(named.outDir, resolvePath('/repo/renderer/out.html').replaceAll('\\', '/'))
  // An explicit outDir wins.
  assert.equal(rendererSourceOptions({...manifest, output: 'site'}, file, {...code, outDir: 'elsewhere'}).outDir, 'elsewhere')
})

test('a renderer source is checked strictly, naming its first problem', () => {
  const base = {format: 'projections.renderer', version: 0, name: 'flags', title: 'Flags', handles: []}
  assert.deepEqual(parseRendererSource({...base, output: 'index.html'}), {...base, output: 'index.html'})
  const built = {command: ['npm', 'run', 'build'], output: 'dist'}
  assert.deepEqual(parseRendererSource({...base, build: built}), {...base, build: built})
  const problems = [
    [base, /exactly one of output/u],
    [{...base, output: 'dist', build: built}, /exactly one of output/u],
    [{...base, output: '../outside'}, /output must be a path inside the package/u],
    [{...base, output: '/abs'}, /output must be a path inside the package/u],
    [{...base, output: 'a\\b'}, /output must be a path inside the package/u],
    [{...base, build: {command: [], output: 'dist'}}, /build\.command must be an argv/u],
    [{...base, build: {command: [''], output: 'dist'}}, /build\.command must be an argv/u],
    [{...base, build: {command: 'npm run build', output: 'dist'}}, /build\.command must be an argv/u],
    [{...base, build: {command: ['npm'], output: '../dist'}}, /build\.output must be a path inside the package/u],
    [{...base, build: {command: ['npm']}}, /build\.output must be a path inside the package/u],
    [{...base, build: {command: ['npm'], output: 'dist', shell: true}}, /build must be/u],
    // The build fields an earlier revision took are unknown now.
    [{...base, output: 'dist', runtime: 'sdk'}, /unknown fields/u],
    [{...base, output: 'dist', entry: 'src/main.ts'}, /unknown fields/u],
    [JSON.parse(`{${JSON.stringify(base).slice(1, -1)}, "output": "dist", "__proto__": {"x": 1}}`), /unknown fields/u],
  ]
  for (const [source, problem] of problems) assert.throws(() => parseRendererSource(source), problem, JSON.stringify(source))
})
