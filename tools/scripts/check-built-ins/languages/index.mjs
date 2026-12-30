// The built-ins check's language adapters, one per SDK whose libraries a built-in may build on: each SDK's
// `.sdks/<language>.yaml` names its adapter (`gate`). An adapter decides, from source and without the language's
// toolchain:
//
// - `libraryKind(repo, path)`: whether a declared library is this language's;
// - `libraryProblems(repo, library, context)`: (a), the library is public API;
// - `ownsFile(file)` and `entryProblems(repo, file, source, declaration, context, libraries)`: (b), an entry file uses
//   only public API;
// - `conformanceEvidence(repo, file, source, libraries, composition)`: (c), whether the conformance test is a test and
//   a test case uses the composition through the library; and `testsThroughLibrary(repo, file, source, library)`,
//   whether it uses the library as an extension would;
// - `stages(repo, library)`: (e) and (f) of ../stages.mjs, `{names, built, reads}`: the library's exported stage names,
//   those an exported factory builds, and where it reads the definition's inputs outside its options module; or
//   undefined for a library the stage rules don't read.
import {csharp} from './csharp.mjs'
import {elixir} from './elixir.mjs'
import {go} from './go.mjs'
import {java} from './java.mjs'
import {php} from './php.mjs'
import {python} from './python.mjs'
import {rust} from './rust.mjs'
import {typescript} from './typescript.mjs'

/**
 * The adapters, in the order a library's kind is decided: an npm specifier, a crate, a C# project, a Java project, a Go
 * package, a Python package, a Mix project, then a PHP package.
 */
export const adapters = [typescript, rust, csharp, java, go, python, elixir, php]

/** The adapter whose library `library` is, or undefined. */
export const adapterOfLibrary = (repo, library) => adapters.find(adapter => adapter.libraryKind(repo, library))

/** The adapter that reads `file`, or undefined. */
export const adapterOfFile = file => adapters.find(adapter => adapter.ownsFile(file))

/** The libraries `declaration` declares that are `adapter`'s. */
export const librariesOf = (repo, declaration, adapter) =>
  declaration.library.filter(library => adapterOfLibrary(repo, library) === adapter)
