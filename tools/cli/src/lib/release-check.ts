// Checks that every shipped manifest, the dependencies between them and both lockfiles carry the release version
// (release.ts).
import {isDeepStrictEqual} from 'node:util'
import {
  dependencyFields,
  isVersion,
  lineOf,
  lockedCrates,
  pathDependencies,
  type PythonPackage,
  readRelease,
  table,
  tagVersion,
  unreleasedVersion,
  type VersionProblem,
} from './release.ts'
import {pendingRemovals} from './pending-removals.ts'
import {readText} from './repo.ts'
import {isRecord, isString, optional, parseJson, recordOf, shape} from './guards.ts'

/** package-lock.json's `packages`, each an entry whose version and dependencies are checked against its manifest. */
export const isLockfile = shape({packages: optional(recordOf(isRecord))})

/** A manifest whose own version isn't `version`, as a problem at that version (or the file when it has none). */
function ownVersionProblems(
  manifest: {file: string; text: string; version: {value: string; index: number} | undefined},
  version: string,
  message: (found: string) => string,
): VersionProblem[] {
  if (manifest.version?.value === version) return []
  return [
    {
      file: manifest.file,
      ...(manifest.version ? {line: lineOf(manifest.text, manifest.version.index)} : {}),
      message: message(manifest.version?.value ?? 'unversioned'),
    },
  ]
}

/**
 * Everything that disagrees with one release version: the Cargo workspace's, or the tag's when `tag` is given.
 * Empty when every shipped manifest, the dependencies between them and both lockfiles carry the same version.
 */
export function versionProblems(root: string, tag?: string): VersionProblem[] {
  const problems: VersionProblem[] = []
  const {version, crates, workspaces, python, dotnet, maven, composer, mix, ruby} = readRelease(root)
  const cargo = readText(root, 'Cargo.toml') ?? ''
  if (!version) {
    problems.push({file: 'Cargo.toml', message: 'Cargo.toml has no [workspace.package] version, the release version'})
    return problems
  }
  if (!isVersion(version)) problems.push({file: 'Cargo.toml', message: `The release version ${version} is not MAJOR.MINOR.PATCH`})
  problems.push(...pendingRemovals(root, version))
  if (tag !== undefined) {
    const tagged = tagVersion(tag)
    const index = cargo.indexOf(`"${version}"`)
    if (!tagged) problems.push({file: 'Cargo.toml', message: `${tag} is not a release tag such as v${version}`})
    else if (tagged !== version) {
      problems.push({file: 'Cargo.toml', line: lineOf(cargo, index), message: `The tag is ${tag}, but the release version is ${version}`})
    }
  }

  for (const crate of crates) {
    const expected = crate.released ? version : unreleasedVersion
    if (crate.version !== expected) {
      const why = crate.released ? 'inherit the release version (version.workspace = true)' : `stay at ${unreleasedVersion}`
      problems.push({
        file: crate.file,
        message: `${crate.name} is ${crate.version ?? 'unversioned'}; crates in ${crate.released ? 'packages/' : `${crate.path.split('/')[0]}/`} ${why}`,
      })
    }
    if (!crate.released && !/^publish\s*=\s*false\s*$/mu.test(table(crate.text, 'package')?.body ?? '')) {
      problems.push({file: crate.file, message: `${crate.name} is outside packages/, so it is never released: set publish = false`})
    }
  }
  const crateVersions = new Map(crates.map(crate => [crate.name, crate.version]))
  for (const crate of crates) {
    for (const dependency of pathDependencies(crate.text)) {
      const wanted = crateVersions.get(dependency.name)
      if (wanted !== undefined && dependency.requirement !== wanted) {
        problems.push({
          file: crate.file,
          line: lineOf(crate.text, dependency.index),
          message: `${crate.name} requires ${dependency.name} ${dependency.requirement}, not its version ${wanted}`,
        })
      }
    }
  }
  const lock = readText(root, 'Cargo.lock')
  if (lock !== undefined) {
    for (const locked of lockedCrates(lock)) {
      const wanted = crateVersions.get(locked.name)
      if (wanted !== undefined && locked.version !== wanted) {
        problems.push({
          file: 'Cargo.lock',
          line: lineOf(lock, locked.index),
          message: `Cargo.lock has ${locked.name} ${locked.version}, not ${wanted}: run cargo update --workspace`,
        })
      }
    }
  }

  for (const pythonPackage of python) problems.push(...pythonProblems(pythonPackage, version))
  for (const props of dotnet) {
    problems.push(
      ...ownVersionProblems(props, version, found => `The .NET packages are ${found}, not the release version ${version}: set <Version>`),
    )
  }

  // Packages whose manifest holds its own version: what each is, and the field that holds it.
  const ownVersions = [
    ...composer.map(manifest => ({manifest, what: 'The Composer package', field: '"version"'})),
    ...mix.map(manifest => ({manifest, what: 'The Hex package', field: '@version'})),
    ...ruby.map(manifest => ({manifest, what: 'The Ruby gem', field: 'VERSION'})),
  ]
  for (const {manifest, what, field} of ownVersions) {
    problems.push(
      ...ownVersionProblems(manifest, version, found => `${what} is ${found}, not the release version ${version}: set ${field}`),
    )
  }

  for (const artifact of maven) {
    problems.push(
      ...ownVersionProblems(
        artifact,
        version,
        found => `The Maven artifact is ${found}, not the release version ${version}: set its <version>`,
      ),
    )
    for (const dependency of artifact.dependencies.filter(found => found.value !== version)) {
      problems.push({
        file: artifact.file,
        line: lineOf(artifact.text, dependency.index),
        message: `The Maven artifact depends on ${dependency.artifactId} ${dependency.value}, which releases with it at ${version}`,
      })
    }
  }

  const workspaceVersions = new Map(workspaces.map(workspace => [workspace.name, String(workspace.manifest.version)]))
  for (const workspace of workspaces) {
    const actual = workspace.manifest.version
    const line = lineOf(workspace.text, Math.max(0, workspace.text.indexOf('"version"')))
    if (workspace.released && actual !== version) {
      problems.push({file: workspace.file, line, message: `${workspace.name} is ${String(actual)}, not the release version ${version}`})
    }
    if (!workspace.released) {
      if (actual !== unreleasedVersion) {
        problems.push({
          file: workspace.file,
          line,
          message: `${workspace.name} is outside packages/, so it is never released: it stays at ${unreleasedVersion}`,
        })
      }
      if (workspace.manifest.private !== true) {
        problems.push({
          file: workspace.file,
          message: `${workspace.name} is outside packages/, so it is never released: set "private": true`,
        })
      }
    }
  }
  const rootManifest = readText(root, 'package.json')
  const manifests = [
    ...(rootManifest === undefined
      ? []
      : [{file: 'package.json', text: rootManifest, manifest: parseJson(rootManifest, isRecord, 'package.json')}]),
    ...workspaces,
  ]
  for (const {file, text, manifest} of manifests) {
    for (const [name, range] of workspaceDependencies(manifest)) {
      const wanted = workspaceVersions.get(name)
      if (wanted !== undefined && range !== wanted) {
        problems.push({
          file,
          line: lineOf(text, Math.max(0, text.indexOf(`"${name}"`))),
          message: `${String(manifest.name)} depends on ${name} ${isString(range) ? range : JSON.stringify(range)}; workspaces depend on each other at their exact version, ${wanted}`,
        })
      }
    }
  }
  const npmLock = readText(root, 'package-lock.json')
  if (npmLock !== undefined) {
    const packages = parseJson(npmLock, isLockfile, 'package-lock.json').packages ?? {}
    for (const workspace of workspaces) {
      const entry = packages[workspace.path]
      const expected = lockEntry(workspace.manifest)
      if (!entry || !isDeepStrictEqual(lockEntry(entry), expected)) {
        problems.push({
          file: 'package-lock.json',
          message: `package-lock.json records ${workspace.name} (${workspace.path}) at another version or with other workspace dependencies: run npm install --package-lock-only`,
        })
      }
    }
  }
  return problems
}

/** A manifest's dependencies on other workspaces, `[name, range]`, every field. */
function workspaceDependencies(manifest: Record<string, unknown>): [string, unknown][] {
  // A range that isn't a string is kept, to be reported as the mismatch it is.
  return dependencyFields.flatMap(field => {
    const dependencies = manifest[field]
    return isRecord(dependencies) ? Object.entries(dependencies) : []
  })
}

/** What a lockfile entry must agree with its manifest on: the version and the ranges of every dependency. */
function lockEntry(manifest: Record<string, unknown>) {
  return {version: manifest.version, ...Object.fromEntries(dependencyFields.map(field => [field, manifest[field] ?? {}]))}
}

/** A Python package's own version and its exact requirements of those that release with it, held to `version`. */
function pythonProblems(pythonPackage: PythonPackage, version: string): VersionProblem[] {
  return [
    ...ownVersionProblems(
      pythonPackage,
      version,
      found => `The Python package is ${found}, not the release version ${version}: set [project] version`,
    ),
    ...pythonPackage.dependencies.flatMap(dependency =>
      ownVersionProblems(
        {...pythonPackage, version: dependency},
        version,
        found => `The Python package requires ${dependency.name}==${found}, which releases with it at ${version}`,
      ),
    ),
  ]
}
