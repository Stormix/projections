# Dependency advisories

`npm run check:advisories` checks the repository's locked dependencies against
[OSV](https://osv.dev), which covers GitHub advisories and RustSec advisories
for Rust crates:

- npm and Cargo: the root `package-lock.json` and `Cargo.lock`.
- NuGet: every `packages.lock.json`. A .NET project keeps one by setting
  `RestorePackagesWithLockFile`; without it, its packages aren't checked.
- Go: every `go.mod`'s required modules, after its `replace` directives. Since
  Go 1.17 these are every module the build uses; `go.sum` also lists modules the
  build only consulted, so it isn't read.
- Python: exact pins (`name==version`) in every `requirements*.txt`, and every
  `uv.lock` and `poetry.lock`. A range such as `Django>=4.2,<6` names no one
  version, so it isn't checked.

The script sends only package names and versions to `api.osv.dev` and never
touches npm's audit endpoint. CI runs this check nightly, on every push to
`main` and on pull requests that change one of those ecosystems' manifests or
lockfiles, via the `advisories` job in `.github/workflows/ci.yml`;
[`.github/ci-rules.json`](../../.github/ci-rules.json) says which. Other pull
requests rely on dependency review alone, so an advisory published upstream
doesn't block a change that can't fix it (see
[Vulnerabilities in dependencies](../../CONTRIBUTING.md#vulnerabilities-in-dependencies)).
Files under `fixtures/` and `testdata/` are test data and aren't scanned.

When an advisory can't be fixed right away, allow it by ID (`--allow`) in the
`check:advisories` script and document it below with the rationale and exit
plan. Remove both the flag and the entry once the fix lands.

## Allowed

- [RUSTSEC-2020-0163](https://rustsec.org/advisories/RUSTSEC-2020-0163) flags
  `term_size` 0.3.2 as unmaintained (not a vulnerability). `tokei` 15.0.0 — the
  latest release, pinned exactly by `packages/extractors/code-statistics` —
  depends on it unconditionally. Only tokei's binary calls it to detect terminal
  width; the library code our extractor links never uses it. **Exit plan:** wait
  for a tokei release without it
  ([XAMPPRocky/tokei#1347](https://github.com/XAMPPRocky/tokei/pull/1347)
  switches to `terminal_size`). Don't fork tokei for this.
- [RUSTSEC-2026-0543](https://rustsec.org/advisories/RUSTSEC-2026-0543),
  [RUSTSEC-2026-0555](https://rustsec.org/advisories/RUSTSEC-2026-0555), and
  [RUSTSEC-2026-0559](https://rustsec.org/advisories/RUSTSEC-2026-0559) flag
  `chrono`, `chrono-tz`, and `chrono-tz-build` as unmaintained (not
  vulnerabilities). They are pulled in only by `tera` 1, a build dependency of
  `tokei` 15.0.0 whose default `builtins` feature includes date filters when
  tokei's build script renders its language table. Nothing compiled into the CLI
  links them (`cargo tree -i chrono -e normal --target all` prints nothing), and
  Cargo doesn't let us disable default features on a transitive build
  dependency. **Exit plan:** wait for a tokei release whose build script drops
  tera or disables its default features. Don't fork tokei for this.

- [RUSTSEC-2026-0574](https://rustsec.org/advisories/RUSTSEC-2026-0574),
  [RUSTSEC-2026-0575](https://rustsec.org/advisories/RUSTSEC-2026-0575),
  [RUSTSEC-2026-0576](https://rustsec.org/advisories/RUSTSEC-2026-0576),
  [RUSTSEC-2026-0577](https://rustsec.org/advisories/RUSTSEC-2026-0577),
  [RUSTSEC-2026-0578](https://rustsec.org/advisories/RUSTSEC-2026-0578),
  [RUSTSEC-2026-0579](https://rustsec.org/advisories/RUSTSEC-2026-0579),
  [RUSTSEC-2026-0580](https://rustsec.org/advisories/RUSTSEC-2026-0580),
  [RUSTSEC-2026-0581](https://rustsec.org/advisories/RUSTSEC-2026-0581),
  [RUSTSEC-2026-0582](https://rustsec.org/advisories/RUSTSEC-2026-0582) mark
  functions of `heapless` 0.7.17 unsound (fixed in 0.9.4), and
  [RUSTSEC-2023-0089](https://rustsec.org/advisories/RUSTSEC-2023-0089) flags
  its `atomic-polyfill` as unmaintained. `starlark` 0.14.3, the latest release,
  which runs Starlark scripts (experimental), depends on `pagable`, which
  depends on `postcard` 1 with its default features, which turn on `heapless`
  0.7; Cargo doesn't let us disable a transitive dependency's default features.
  The advisories concern `heapless`'s sorted linked list, SPSC queue, index map,
  deque, history buffer, memory pools and `vec::IntoIter`'s drop. `postcard`
  uses only `heapless::Vec` and `heapless::String`, for its `to_vec` serializer
  and the size of those types, and `pagable` serializes through a flavor of its
  own, so none of the affected functions runs. **Exit plan:** a `starlark`
  release whose `pagable` drops `postcard`'s default features or moves to
  `postcard` 2. Don't fork starlark-rust for this.
- [RUSTSEC-2024-0388](https://rustsec.org/advisories/RUSTSEC-2024-0388)
  (`derivative`),
  [RUSTSEC-2025-0057](https://rustsec.org/advisories/RUSTSEC-2025-0057)
  (`fxhash`) and
  [RUSTSEC-2024-0436](https://rustsec.org/advisories/RUSTSEC-2024-0436)
  (`paste`) flag crates as unmaintained (not vulnerabilities). `starlark` 0.14.3
  and its `starlark_map` and `starlark_syntax` depend on them directly;
  `derivative` and `paste` are proc macros that run only at build time. **Exit
  plan:** a `starlark` release that replaces them.
- [GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr) flags
  `minimatch` 11.0.0 to 11.0.24: compiling certain patterns takes superlinear
  CPU time. The fix is 11.0.25, and the newest `minimatch` the npm feed in
  `.npmrc` offers is 11.0.22. The locked 11.0.12 is a development dependency
  only, through `glob`, `eslint`, `@eslint/config-array`,
  `@typescript-eslint/typescript-estree`, `eslint-plugin-import-x` and
  `eslint-plugin-jsx-a11y`. It compiles the repository's own lint and build
  patterns, and nothing shipped depends on it. **Exit plan:** once the feed
  offers 11.0.25 or later, update `minimatch` in the lockfile (and the overrides
  above), then remove this entry and its `--allow`. Don't install from outside
  the feed for this.

## Overrides

The root `package.json` `overrides` block pins transitive dependencies to
patched versions when their direct dependants haven't widened their ranges yet.
Keep each override scoped to the specific dependant that needs it.

- `@joshwooding/vite-plugin-react-docgen-typescript` is pinned to `glob` 14
  (covering GHSA-3g3m-2fjr-6pw4, and transitively `minimatch` 11 for
  GHSA-g3hv-75wg-m249). `@storybook/react-vite` pulls in this plugin, whose
  latest release (0.7.0) still asks for `glob` 13. Storybook docgen is disabled
  (`typescript.reactDocgen` in `tools/storybook/.storybook/main.ts`), and the
  Storybook build passes with the override. Remove it once the plugin supports
  `glob` 14.
- `eslint`, `@eslint/config-array`, and `@typescript-eslint/typescript-estree`
  are pinned to `minimatch` 11 for GHSA-g3hv-75wg-m249.

Note that npm 11 doesn't always re-resolve an existing lockfile entry after you
edit an override. If `npm ls glob` still reports the old version, run
`npm update <dependant>` (here, the docgen plugin) and verify again.
