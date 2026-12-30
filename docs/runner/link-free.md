# A copy with no links in it

An extractor reads only the revision's files, never what a symlink or junction
in it names. The SDKs refuse a link at any component of a path they read, by
opening each directory relative to the one before it. Where an extractor's
runtime can't do that, the runner gives it a copy of its files with no links in
it.

A runtime that can't read a file without following a link on some operating
system (the Java SDK on Java 17 to 21, and the PHP SDK, on Windows and macOS)
declares those systems in `extractor.linkFree`:

```json
"extractor": {"command": ["java", "-jar", "tools/extractor.jar"], "access": "files", "linkFree": ["windows", "macos"]}
```

On those systems, wherever the revision is on disk (in place, in a workspace or
in a temporary copy, never from Git objects), the runner copies the files the
extractor may read (its listed files within its scope, and its build outputs)
into a new private directory, `repository.linkFree.root` in its request, opening
each without following a link at any component. Only regular files are copied:
symlinks, junctions and special files are left out, and the extraction's
`limitations` name them; a copy that left nothing out adds no limitation. Tools
still run in `repository.root`. Under container isolation the copy is mounted
read-only at `/link-free`. It holds at most 50,000 files and the copy limit's
bytes (`PROJECTIONS_MAX_COPY_BYTES`, 256 MiB by default); narrow a larger one
with `execution.scope`. Two of the revision's paths that differ only in case (or
Unicode normalization) fail the copy where the temporary directory's file system
ignores the difference, since a read of either could find the other's file;
point `TMPDIR` at a case-sensitive file system for such a revision. The copy is
made for every run on a system the definition names, whatever version of its
runtime the command starts, so name only the systems that need it
([0072](../../.decisions/0072-runner-gives-a-link-free-copy.md)).

## Built-ins

A built-in whose runtime can't read without following a link on some operating
system gets the same copy there, without any declaration in its definition: the
built-in itself says which systems need it, and its page says so. The built-ins
written in PHP (`php-public-api`, `laravel-schema` and `laravel-routes`) read
from a copy on macOS and Windows, where PHP can't tell a file it opened from one
a link led to
([the PHP SDK](../../packages/extractors/sdk-php/README.md#reading-the-revision)),
and so does `jpa-schema`, written in Java, whose program the machine's Java
runs, which may be 17 to 21. On Linux, and for a commit read from Git objects,
nothing changes. The limits above hold: a copy over 50,000 files or the copy
limit's bytes fails, saying to narrow it with `execution.scope`.

## In the request

`repository.linkFree.root` names the copy: a private directory holding the files
the extractor may read (the listed files within `repository.scope`, and
`repository.buildOutputs`) at the same relative paths as under
`repository.root`, with only regular files and directories in it. Read the
revision's files there by path, which no link can redirect; run tools in
`repository.root`. It's absent when the definition doesn't name the runner's
operating system, and in `git-objects` mode, where nothing is on disk. The Java
SDK's `Request.readBytes` and `Request.readText`, the PHP SDK's
`Request::readBytes` and `Request::readText`, and the TypeScript SDK's
`request.readBytes` and `request.readText` read from it when it's present
([the request](../contracts/extractors.md)). On Windows the TypeScript SDK can't
otherwise rule out a junction another process swaps in during a read, so a
TypeScript extractor that reads files there declares `linkFree: ["windows"]`.
