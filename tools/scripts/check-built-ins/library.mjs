// The built-ins check's first check: a built-in's library is public API, as its language's adapter
// (languages/) decides.
import {adapterOfLibrary} from './languages/index.mjs'
import {npmSdk} from './names.mjs'

export * from './names.mjs'
export {goImportPath} from './go.mjs'

/**
 * What a declared library is, by what is at its path: `npm` (an SDK export), `rust` (a crate), `csharp` (a project), `java`
 * (a project), `go` (a package), `python` (a package), `elixir` (a Mix project) or `php` (a Composer package).
 */
export const libraryKind = (repo, library) => adapterOfLibrary(repo, library)?.kind

/** (a): problems with one declared library, which must be public API. */
export function libraryProblems(repo, library, sdkExports) {
  const adapter = adapterOfLibrary(repo, library)
  if (!adapter) {
    return [
      `${library} is not a Go package, a Rust crate, a C# project, a Java project, a Python package, a Mix project, a PHP package or an export of ${npmSdk}`,
    ]
  }
  return adapter.libraryProblems(repo, library, {sdkExports})
}
