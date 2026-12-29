// Proves the Python distributions as the release attaches them: built twice from this commit, the same bytes; each wheel
// holding its import package's files as Git tracks them and its license, and nothing else, each sdist those files too,
// with the metadata the release needs (the name, the release's version, Python 3.9 or newer, MIT, and a library
// requiring the SDK at the same version); and, installed by pip from these files alone into a fresh virtual environment,
// running python-public-api's and django-migrations' default compositions as extractors, outside this repository. The
// release proof runs it on the files it attaches (`--dir`), which it builds once more to compare.
//
//   node packages/extractors/sdk-python/scripts/check-dists.mjs [--dir <directory>]
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {
  assetNames,
  buildDistributions,
  distributions,
  fileStem,
  pep440,
  releaseVersion,
  run,
  trackedFiles,
  virtualEnvironment,
} from './release-asset.mjs'

/** The metadata every distribution has, besides its name, version and requirements. */
export const expected = {requiresPython: '>=3.9', license: 'MIT'}

/** What a distribution requires: the SDK nothing, a library the SDK at the release's version. */
export const requirements = ({name}, version) => (name === distributions[0].name ? [] : [`${distributions[0].name}==${version}`])

/** Reads each wheel's and sdist's entries and metadata, printing them as JSON: run by the virtual environment's Python. */
const inspect = `
import email.parser, json, sys, tarfile, zipfile
facts = {}
for path in sys.argv[1:]:
    if path.endswith(".whl"):
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            metadata = archive.read(next(name for name in names if name.endswith(".dist-info/METADATA"))).decode()
    else:
        with tarfile.open(path, "r:gz") as archive:
            names = [member.name for member in archive.getmembers() if member.isfile()]
            metadata = archive.extractfile(next(name for name in names if name.count("/") == 1 and name.endswith("/PKG-INFO"))).read().decode()
    parsed = email.parser.Parser().parsestr(metadata)
    facts[path] = {
        "names": sorted(names),
        "name": parsed["Name"],
        "version": parsed["Version"],
        "requiresPython": parsed["Requires-Python"],
        "license": parsed["License-Expression"],
        "requires": parsed.get_all("Requires-Dist") or [],
    }
print(json.dumps(facts))
`

/** The files a distribution's import package ships: each one Git tracks in its directory, from the distribution's. */
export const moduleFiles = ({directory, module}) => trackedFiles(`${directory}/${module}`).map(file => `${module}/${file}`)

/**
 * What's wrong with a distribution's wheel and sdist, which `facts` describe (by inspect), at the release `version`,
 * given the files its import package ships.
 */
export function distributionProblems(distribution, facts, version, files) {
  const problems = []
  const names = assetNames(distribution, version)
  const stem = `${fileStem(distribution.name)}-${pep440(version)}`
  const wanted = {...expected, name: distribution.name, version: pep440(version)}
  for (const [kind, file] of [
    ['wheel', names.wheel],
    ['sdist', names.sdist],
  ]) {
    const found = facts[file]
    if (!found) {
      problems.push(`${file} is missing`)
      continue
    }
    for (const [key, value] of Object.entries(wanted)) {
      if (found[key] !== value) problems.push(`${file}: ${key} is ${JSON.stringify(found[key])}, not ${JSON.stringify(value)}`)
    }
    const requires = requirements(distribution, version)
    const spelled = requirements(distribution, pep440(version))
    if (JSON.stringify(found.requires) !== JSON.stringify(requires) && JSON.stringify(found.requires) !== JSON.stringify(spelled)) {
      problems.push(`${file}: it requires ${JSON.stringify(found.requires)}, not ${JSON.stringify(requires)}`)
    }
    const shipped = found.names.filter(name => !name.includes('.dist-info/'))
    if (kind === 'wheel') {
      const extra = shipped.filter(name => !files.includes(name))
      const missing = files.filter(name => !shipped.includes(name))
      if (extra.length) problems.push(`${file} holds ${extra.join(', ')}, which isn't ${distribution.module}'s`)
      if (missing.length) problems.push(`${file} lacks ${missing.join(', ')}`)
      if (!found.names.includes(`${stem}.dist-info/licenses/LICENSE`)) problems.push(`${file} lacks its license`)
    } else {
      const missing = [...files, 'LICENSE', 'pyproject.toml', 'PKG-INFO'].filter(name => !found.names.includes(`${stem}/${name}`))
      const compiled = found.names.filter(name => /__pycache__|\.py[co]$/u.test(name))
      if (missing.length) problems.push(`${file} lacks ${missing.join(', ')}`)
      if (compiled.length) problems.push(`${file} holds ${compiled.join(', ')}, which no checkout has`)
    }
  }
  return problems
}

/** The extractor request for a repository at `root`, in place, with no trust and no network. */
const request = (id, root) => ({
  protocolVersion: 0,
  projection: {id, definition: {id}},
  repository: {mode: 'in-place', root, revision: {kind: 'commit', ref: 'HEAD', commit: '0'.repeat(40), dirty: false}},
  capabilities: {trusted: false, network: false},
})

/** A Git repository in `directory` holding `files` (path to text). */
function repository(directory, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(directory, path, '..'), {recursive: true})
    writeFileSync(join(directory, path), text)
  }
  run('git', ['init', '-q', directory])
  run('git', ['add', '.'], {cwd: directory})
}

/** Fails unless every module of ours an extractor imported came from the virtual environment, and runs `body`. */
const fromInstalled = body => `
import sys
${body.import}
for name, module in list(sys.modules.items()):
    if name.split(".")[0] in ("projections", "projections_django", "projections_python"):
        if not (module.__file__ or "").startswith(sys.prefix):
            raise SystemExit(f"{name} came from {module.__file__}, not the installed wheels in {sys.prefix}")
${body.run}
`

/** An extractor run by `interpreter` from `scratch`, as a team's would be: what it extracted. */
function extract(interpreter, scratch, id, code, root) {
  const script = join(scratch, `${id}.py`)
  writeFileSync(script, code)
  const environment = {...process.env}
  delete environment.PYTHONPATH
  return JSON.parse(run(interpreter, [script], {cwd: scratch, env: environment, input: JSON.stringify(request(id, root))}))
}

/** The wheels in `directory`, installed by pip from those files alone into a fresh environment, run as extractors. */
function installed(directory, version, scratch) {
  const interpreter = virtualEnvironment(join(scratch, 'installed'))
  run(interpreter, [
    '-m',
    'pip',
    'install',
    '--quiet',
    '--disable-pip-version-check',
    '--no-index',
    '--only-binary',
    ':all:',
    '--find-links',
    directory,
    ...distributions.map(({name}) => `${name}==${pep440(version)}`),
  ])

  const library = join(scratch, 'library')
  repository(library, {
    'pyproject.toml': '[project]\nname = "tinyshop"\nversion = "1.0.0"\n',
    'tinyshop/__init__.py': 'def checkout(cart: list) -> int:\n    """Totals the cart."""\n    return len(cart)\n',
  })
  const api = extract(
    interpreter,
    scratch,
    'python-public-api',
    fromInstalled({import: 'from projections_python.api import defaults, run', run: 'run(defaults)'}),
    library,
  )
  if (!api.entities?.some(entity => entity.id === 'python:tinyshop.checkout' && entity.kind === 'function')) {
    throw new Error(`python-public-api, from the installed wheels, drew no tinyshop.checkout: ${JSON.stringify(api)}`)
  }

  const project = join(scratch, 'project')
  repository(project, {
    'shop/__init__.py': '',
    'shop/migrations/__init__.py': '',
    'shop/migrations/0001_initial.py': [
      'from django.db import migrations, models',
      '',
      '',
      'class Migration(migrations.Migration):',
      '    initial = True',
      '    dependencies = []',
      '    operations = [',
      '        migrations.CreateModel(',
      '            name="Book",',
      '            fields=[("id", models.AutoField(primary_key=True)), ("title", models.CharField(max_length=200))],',
      '        ),',
      '    ]',
      '',
    ].join('\n'),
  })
  const schema = extract(
    interpreter,
    scratch,
    'django-migrations',
    fromInstalled({import: 'from projections_django.migrations import defaults, run', run: 'run(defaults)'}),
    project,
  )
  if (!schema.entities?.some(entity => entity.id === 'column:table%3Ashop_book/title' && entity.kind === 'column')) {
    throw new Error(`django-migrations, from the installed wheels, drew no shop_book.title: ${JSON.stringify(schema)}`)
  }
  return interpreter
}

function main() {
  const {values} = parseArgs({options: {dir: {type: 'string'}}})
  const version = releaseVersion()
  // Its real path: macOS's temporary directory is under /var, a link to /private/var, which Python reports.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'projections-python-dists-')))
  try {
    // Files given are held to ones built again here, with the same toolchain, as two builds of this commit are.
    const directory = values.dir ? resolve(values.dir) : join(scratch, 'first')
    if (!values.dir) buildDistributions(directory)
    const again = join(scratch, 'second')
    const files = buildDistributions(again).map(file => file.slice(again.length + 1))
    for (const file of files) {
      if (!readFileSync(join(directory, file)).equals(readFileSync(join(again, file)))) {
        throw new Error(`Building ${file} again from this commit gave other bytes than ${join(directory, file)}'s`)
      }
    }
    const interpreter = installed(directory, version, scratch)
    const facts = JSON.parse(run(interpreter, ['-c', inspect, ...files.map(file => join(directory, file))]))
    const named = Object.fromEntries(Object.entries(facts).map(([path, fact]) => [path.slice(directory.length + 1), fact]))
    const problems = distributions.flatMap(distribution => distributionProblems(distribution, named, version, moduleFiles(distribution)))
    if (problems.length) throw new Error(problems.map(problem => `- ${problem}`).join('\n'))
    console.log(`${files.join(', ')}: at ${pep440(version)}, installed and run outside the repository`)
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
