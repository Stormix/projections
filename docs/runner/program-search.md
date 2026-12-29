# How the runner finds a command's program

A command's argv runs without a shell. This page covers how the runner finds the
program it names: a bare `python3` or `python`, any other name with or without
`--trust`, Windows' extensions and batch files, `projections doctor`, and
commands in a container. The rest of a command's process, its environment and
its limits, is in the [extractor contract](../contracts/extractors.md#process).

When a command starts with the bare program name `python3` or `python`, the
runner resolves this machine's Python 3 regardless of how the launcher is named:
it tries the name as written, then the other name, and finally the Windows
`py -3` launcher, running the first one that reports Python 3. That way
`["python3", "extract.py"]` works on macOS, Linux, and Windows machines that
only have `python` or `py`, while skipping a `python` that points to Python 2.
Any other program is found on `PATH` by the run's trust. Under `--trust`, where
the repository already runs its own code (custom commands, `prepare` steps,
renderer builds), it is the plain `PATH` search, so an activated `.venv/bin` or
`node_modules/.bin` in the repository is found, by its absolute path, but never
in a relative or empty `PATH` entry. Without `--trust` (built-ins,
`projections doctor`, the runner's own `git` and container engine), a name
without a directory is found on every platform outside relative `PATH`
directories, the examined repository (with every other checkout of it: the main
one and each linked worktree), the revision's workspace and the command's
directory, by its absolute path, or the command doesn't start. When it isn't
found, the failure says so, and that relative directories were skipped when
`PATH` has any. On Windows a bare name such as `npm` is found either way with
`.com`, `.exe`, `.bat` and `.cmd` in that order. A bare `python3` or `python`'s
interpreter is found the same way; `doctor` asks it, and `go` and `dotnet`, its
version from a fresh directory of its own in the temporary directory, with a
`PATH` without relative directories or the repository's, and never runs a batch
file. For a command that runs under `--trust`, `doctor` reports the program that
run would find, the repository's own included, but starts only one outside the
repository: an interpreter in an activated `.venv` counts as found, unverified.
A batch file runs through Rust's spawning, which escapes each argument for
`cmd.exe`, with `NoDefaultCurrentDirectoryInExePath` set and relative
directories (and without trust, the repository's) left off its `PATH`. An
explicit path like `.venv/bin/python` runs as written, and commands inside a
container (`--isolation container`) always run as written.

An extractor on the Rust SDK finds the Git it reads the revision with by the
same rules, from the SDK's `programs` module, which the runner's search is:
never in a relative or empty `PATH` entry, the Git directory, the directory it
runs in or the checkout each of those is in, by its absolute path, and on
Windows only as `git.exe`.

So does a tool a Rust SDK extractor runs by a bare name (`cx.tool("node")`): it
is found on the `PATH` it runs with, never in a relative directory, and without
`--trust` never in the examined repository, the directory it runs in or the
checkout either is in, and on Windows only as an `.exe`. A tool whose
environment has no `PATH` at all is found on the runner's own `PATH`, by the
same rules; an empty `PATH` finds nothing.
