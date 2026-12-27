# The extractor's environment

The runner gives the extractor process a minimal, explicit environment:

| Variable                                          | Value                                                                   |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `LANG`, `LC_ALL`                                  | `C.UTF-8`                                                               |
| `TZ`                                              | `UTC`                                                                   |
| `PATH`, `SystemRoot` (Windows)                    | The runner's own                                                        |
| Windows' machine-wide variables (below)           | The runner's own, on Windows                                            |
| Each name in `execution.environment`              | The runner's own, when set                                              |
| `PYTHONPATH` (custom extractors)                  | See [process](extractors.md#process)                                    |
| `GIT_EXEC_PATH`, `GIT_TEMPLATE_DIR`               | The runner's own, only for a built-in that reads Git objects            |
| `TMPDIR`, `TMP`, `TEMP`                           | A private directory the runner removes when the extractor ends          |
| `APPDATA`, `LOCALAPPDATA` (Windows)               | Empty directories inside it, unless `execution.environment` grants them |
| `GOCACHE`                                         | Projections' own Go build cache, replacing a granted value              |
| `CARGO_TARGET_DIR`                                | A Cargo target directory Projections keeps, replacing a granted value   |
| `PROJECTIONS_EXTRACTOR_CACHE` (custom extractors) | The projection's own cache directory, as `cache.directory`              |

What an extractor gets by default follows one rule
([decision 0032](../../.decisions/0032-extractors-get-the-machine.md)): what it
needs to find and run programs, the same for every user of the machine, and a
stand-in or nothing for anything of the user's. On Windows, that is `SystemRoot`
and `SystemDrive`, `windir`, `ProgramFiles`, `ProgramFiles(x86)`,
`ProgramW6432`, `CommonProgramFiles`, `CommonProgramFiles(x86)`,
`CommonProgramW6432`, `ProgramData`, `ALLUSERSPROFILE`,
`PROCESSOR_ARCHITECTURE`, `PROCESSOR_ARCHITEW6432`, `PATHEXT`, `ComSpec`,
`NUMBER_OF_PROCESSORS` and `OS`. A name in `execution.environment` is letters,
digits and underscores, not starting with a digit, and may end in a
parenthesized suffix, as `ProgramFiles(x86)` does.

Each extractor run gets a new temporary directory inside the one granted by
`execution.environment`, or the system temp directory if none is granted. The
runner removes it when the extractor finishes or is killed (including on timeout
or cancellation), so interrupted build tools leave nothing behind. If the runner
itself is killed, the next run removes the directory. Containerized runs keep
the container's `/tmp`. A second private directory beside it holds the file the
extractor publishes its result to, which the request names in `result.file`,
never an environment variable, so the tools it runs don't inherit it; a
container sees it read-write at `/result`
([publishing the result](extractor-result.md)). The Rust and .NET extractor SDKs
pass `TMPDIR`, `TMP` and `TEMP`, and on Windows the machine's variables and the
`APPDATA` and `LOCALAPPDATA` stand-ins, on to every tool an extractor runs, so a
built-in's tools use them too.

`GOCACHE` and `GOMODCACHE` name the Go build and module caches Projections keeps
in its per-user cache and trims to size budgets, so the Go toolchain an
extractor runs never grows the user's own `~/.cache/go-build` or `~/go/pkg/mod`
(see [toolchain caches](../runner/caches.md#toolchain-caches)).
`PROJECTIONS_TOOLCHAIN_CACHES` lists, comma-separated, the variables the runner
set this way. `GOCACHE` replaces a value the definition grants; a `GOMODCACHE`
the definition grants and the user set wins and isn't listed. Every extractor
gets them whether or not it runs Go, and the Rust extractor SDK passes them on
to every tool. Containerized runs don't get them.

`CARGO_TARGET_DIR` names a Cargo target directory Projections keeps for the
projection and the places the extractor builds from (the examined revision's
directory and the program's) when both outlast the extraction, in place or in a
workspace, and is listed in `PROJECTIONS_TOOLCHAIN_CACHES`; for a temporary copy
it names a private directory in its temporary directory, removed when it ends,
and isn't listed. Cargo takes a workspace's crates as fresh by their files'
modification times, so a target directory shared by two checkouts could give one
the other's build (see
[toolchain caches](../runner/caches.md#toolchain-caches)). It replaces a value
the definition grants, and a granted `CARGO_BUILD_BUILD_DIR` is removed, so
Cargo's intermediate files follow its target directory.

A custom extractor also gets `cache.directory` in its request, the same
directory as `PROJECTIONS_EXTRACTOR_CACHE`: its projection's own, kept across
runs and revisions and trimmed to a budget, for what it builds and downloads
(see [extractor caches](../runner/caches.md#extractor-caches)). It's never for
extractions: an extraction must not depend on what the directory holds, and
nothing in it is part of the extraction cache's key or the definition digest. It
replaces a value the definition grants. Built-in extractors and containerized
runs don't get it.

Nothing else is inherited—no `HOME`, tokens, proxies, or loader hooks unless the
definition explicitly lists them (aside from the runner's own preload for
`node`, described in [process](extractors.md#process)). Keep in mind that
`execution.environment` is an allowlist for hygiene, not a security sandbox or
execution grant.

`projections doctor` checks that NuGet works in the environment a .NET extractor
runs `dotnet` with, which `dotnet --list-sdks` alone never reaches. A `dotnet`
that doesn't answer within 30 seconds is asked once more, since its first run on
a machine can be slow; if it still doesn't answer, doctor warns that it couldn't
check.
