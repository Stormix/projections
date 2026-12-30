//! Interim, until the Swift extractor SDK's mirror repository publishes it
//! (`.decisions/0091-sdks-bundled-until-their-registry-publishes.md`): the Swift extractor SDK's package
//! (`packages/extractors/sdk-swift`), which lets a Swift extractor read its request and write its extraction without
//! handling the protocol's JSON. SwiftPM finds a dependency only through the manifest that declares it, so the runner
//! gives the package to a custom extractor run with `swift run` through the manifest's own environment: it sets
//! [`VARIABLE`] to the package's directory, named `projections-swift` as the mirror's URL names it, and the starter's
//! `Package.swift` depends on that path when it is set, else on the mirror by URL. A distribution embeds the package's
//! manifest, sources and tests (`helpers/swift-sdk`) and unpacks them with its other helpers on first use; a source
//! build copies its checkout's into the per-user cache. A team's repository then holds only its own source.
//!
//! SwiftPM builds into the package's own `.build` by default, which would be inside the examined repository, so the
//! runner also names a build directory of its own ([`scratch_path`]): the projection's extractor cache, kept warm across
//! extractions, unless the command names one itself.

use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context as _, Result};

/// The variable the starter's manifest reads the package's directory from.
pub const VARIABLE: &str = "PROJECTIONS_SWIFT_SDK";

/// The package's directory name, which is its identity to SwiftPM: the mirror's, `githubnext/projections-swift`.
pub const PACKAGE: &str = "projections-swift";

/// Where a distribution keeps the package, relative to its helper directory.
const INSTALLED: &str = "helpers/swift-sdk/projections-swift";

/// The package in a source checkout, from this crate.
const SOURCE: &str = "../extractors/sdk-swift";

/// What of the package a source build copies: the manifest and the targets it declares.
const SOURCE_PARTS: [&str; 3] = ["Package.swift", "Sources", "Tests"];

/// Where the package is mounted in a container.
pub const CONTAINER_DIRECTORY: &str = "/projections/swift/projections-swift";

/// SwiftPM's temporary directory in a container: a tmpfs of its own, since SwiftPM runs what it builds there (its
/// manifest's program, then the package) and `/tmp` is `noexec`.
pub const CONTAINER_TEMPORARY: &str = "/projections/swiftpm";

/// The build directory in a container, in [`CONTAINER_TEMPORARY`]'s tmpfs.
pub const CONTAINER_SCRATCH: &str = "/projections/swiftpm/build";

pub const CONTAINER_SCRATCH_MOUNT: &str = "/projections/swiftpm:rw,exec,nosuid,size=256m,mode=1777";

/// The build directory's name in the projection's extractor cache.
pub const SCRATCH: &str = "swiftpm";

/// Why a Swift extractor can't find the SDK with this CLI, and what to do about it.
pub const MISSING: &str = "This Projections CLI has no copy of the Swift extractor SDK, which the runner gives a Swift \
                           extractor run with `swift run`. Install a release of Projections, or build the CLI from its \
                           checkout";

/// Why a Swift extractor's package can't build: SwiftPM would build it inside the examined repository.
const NO_BUILD_DIRECTORY: &str = "The Swift extractor's package has nowhere to build outside the repository: neither the \
                                  projection's extractor cache nor the run's temporary directory could be made";

/// The option that runs what was built before, in the build directory the command names or SwiftPM's default.
const SKIP_BUILD: &str = "--skip-build";

/// The options that name SwiftPM's build directory.
const SCRATCH_OPTIONS: [&str; 2] = ["--scratch-path", "--build-path"];

/// Whether `argv` builds and runs a package with SwiftPM: its program is the bare name `swift`, and its subcommand
/// `run`. A script (`swift extract.swift`) and a path to a toolchain's `swift` run as written.
pub fn runs_package(argv: &[String]) -> bool {
    matches!(argv, [program, subcommand, ..] if program == "swift" && subcommand == "run")
}

/// The package's directory: under the helper directory `PROJECTIONS_COLLECTOR_ASSETS` names, else in the helpers this
/// executable embeds, unpacked and verified under the cache base `base` (default: the per-user cache), else, in a
/// source build, a copy of the checkout's, unpacked the same way. `None` when there is none.
pub fn package_in(base: Option<&Path>) -> Result<Option<PathBuf>> {
    if let Some(directory) = crate::assets::collector_override()? {
        let package = directory.join(INSTALLED);
        return Ok(package.is_dir().then_some(package));
    }
    if let Some(helpers) = crate::assets::collector_directory_in(base)? {
        let package = helpers.join(INSTALLED);
        return Ok(package.is_dir().then_some(package));
    }
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join(SOURCE);
    if !source.join("Package.swift").is_file() {
        return Ok(None);
    }
    let mut files = Vec::new();
    for part in SOURCE_PARTS {
        collect(&source, part, &mut files)?;
    }
    let entries: Vec<(&str, &[u8])> = files.iter().map(|(path, bytes)| (path.as_str(), bytes.as_slice())).collect();
    let base = match base {
        Some(base) => base.to_owned(),
        None => crate::cache::base()?,
    };
    let directory = crate::cache::unpack(&base, concat!(env!("CARGO_PKG_VERSION"), "-swift-source"), &entries)?;
    Ok(Some(directory.join(PACKAGE)))
}

/// Adds `relative` under `source`, a file or every file in a directory, to `files` as `projections-swift/<relative>`.
fn collect(source: &Path, relative: &str, files: &mut Vec<(String, Vec<u8>)>) -> Result<()> {
    let path = source.join(relative);
    let metadata = fs::symlink_metadata(&path).with_context(|| format!("Cannot read {}", path.display()))?;
    if metadata.is_dir() {
        let mut names: Vec<String> = fs::read_dir(&path)?
            .map(|entry| entry.map(|entry| entry.file_name().to_string_lossy().into_owned()))
            .collect::<Result<_, _>>()?;
        names.sort();
        for name in names {
            collect(source, &format!("{relative}/{name}"), files)?;
        }
    } else if metadata.is_file() {
        files.push((format!("{PACKAGE}/{relative}"), fs::read(&path)?));
    }
    Ok(())
}

/// SwiftPM's options that take their value as the next argument (`swift run --help`), so the executable's name, after
/// which every argument is the executable's own, is the first argument that is neither an option nor such a value.
const VALUED: &[&str] = &[
    "--package-path",
    "--scratch-path",
    "--build-path",
    "--cache-path",
    "--config-path",
    "--security-path",
    "--swift-sdks-path",
    "--toolset",
    "--pkg-config-path",
    "--configuration",
    "-c",
    "-Xcc",
    "-Xswiftc",
    "-Xlinker",
    "-Xcxx",
    "-Xbuild-tools-swiftc",
    "--triple",
    "--sdk",
    "--toolchain",
    "--swift-sdk",
    "--arch",
    "--jobs",
    "-j",
    "--build-system",
    "--debug-info-format",
    "-debug-info-format",
    "--manifest-cache",
    "--explicit-target-dependency-import-check",
    "--experimental-codesize-profile-output-dir",
    "--sanitize",
    "--product",
    "--default-registry-url",
    "--netrc-file",
    "--resolver-fingerprint-checking",
    "--resolver-signing-entity-checking",
    "--traits",
];

/// The arguments SwiftPM reads itself in a `swift run`: those after `run`, up to the executable's name or a `--`.
fn own_options(argv: &[String]) -> &[String] {
    let mut index = 2;
    while let Some(argument) = argv.get(index).map(String::as_str) {
        if argument == "--" || !argument.starts_with('-') {
            break;
        } else if VALUED.contains(&argument) {
            index += 2;
        } else {
            index += 1;
        }
    }
    &argv[2.min(argv.len())..index.min(argv.len())]
}

/// `argv` with SwiftPM's build directory named `directory`, right after `run`, unless SwiftPM's own options name one
/// ([`SCRATCH_OPTIONS`]) or skip the build ([`SKIP_BUILD`]); an argument after the executable's name or `--` is the
/// executable's. Any argv that doesn't
/// run a package ([`runs_package`]) as it is.
pub fn scratch_path<'a>(argv: &'a [String], directory: &str) -> Cow<'a, [String]> {
    if !runs_package(argv) {
        return Cow::Borrowed(argv);
    }
    let options = own_options(argv);
    let named = options.iter().any(|argument| {
        SCRATCH_OPTIONS
            .iter()
            .any(|option| argument == option || argument.starts_with(&format!("{option}=")))
    });
    // A run that skips the build runs what an earlier build left in the package's own build directory.
    if named || options.iter().any(|argument| argument == SKIP_BUILD) {
        return Cow::Borrowed(argv);
    }
    let mut argv = argv.to_vec();
    argv.splice(2..2, ["--scratch-path".to_owned(), directory.to_owned()]);
    Cow::Owned(argv)
}

/// Whether `environment` (`NAME=value` variables, as a container image sets them) names an SDK of its own: a
/// [`VARIABLE`] that isn't empty.
pub fn names_sdk(environment: &[String]) -> bool {
    environment.iter().any(|variable| {
        variable
            .strip_prefix(VARIABLE)
            .and_then(|rest| rest.strip_prefix('='))
            .is_some_and(|value| !value.is_empty())
    })
}

/// `argv` building in [`SCRATCH`] under `cache` ([`scratch_path`]) when it builds a `package`, as it is otherwise:
/// SwiftPM would otherwise build into the examined repository. A package build that names no build directory of its own
/// fails without a `cache` to build in, rather than build there.
pub fn built_in<'a>(argv: &'a [String], package: bool, cache: Option<&Path>) -> Result<Cow<'a, [String]>> {
    match cache.filter(|_| package) {
        Some(cache) => Ok(Cow::Owned(scratch_path(argv, &cache.join(SCRATCH).to_string_lossy()).into_owned())),
        None if package && matches!(scratch_path(argv, ""), Cow::Owned(_)) => Err(anyhow::anyhow!(NO_BUILD_DIRECTORY)),
        None => Ok(Cow::Borrowed(argv)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|part| (*part).to_owned()).collect()
    }

    #[test]
    fn a_package_run_gets_a_build_directory_of_the_runners_unless_it_names_one() {
        assert_eq!(
            scratch_path(&argv(&["swift", "run", "--package-path", "p", "Extract"]), "/cache/swiftpm"),
            argv(&["swift", "run", "--scratch-path", "/cache/swiftpm", "--package-path", "p", "Extract"])
        );
        for written in [
            argv(&["swift", "run", "--scratch-path", "own", "Extract"]),
            argv(&["swift", "run", "--build-path=own"]),
            argv(&["swift", "run", "--skip-build", "--package-path", "p", "Extract"]),
            argv(&["swift", "run", "--manifest-cache", "local", "--skip-build", "Extract"]),
            argv(&["swift", "run", "-debug-info-format", "dwarf", "--skip-build", "Extract"]),
            argv(&["swift", "run", "--explicit-target-dependency-import-check", "error", "--skip-build"]),
            argv(&["swift", "run", "--experimental-codesize-profile-output-dir", "o", "--skip-build"]),
            argv(&["swift", "extract.swift"]),
            argv(&["/opt/swift/bin/swift", "run"]),
            argv(&["python3", "extract.py"]),
            argv(&[]),
        ] {
            assert_eq!(scratch_path(&written, "/cache/swiftpm"), written, "{written:?}");
        }
        assert_eq!(
            scratch_path(&argv(&["swift", "run", "Extract", "--scratch-path", "own"]), "/s"),
            argv(&["swift", "run", "--scratch-path", "/s", "Extract", "--scratch-path", "own"]),
            "after the executable's name, the executable's arguments"
        );
        assert_eq!(
            scratch_path(
                &argv(&[
                    "swift",
                    "run",
                    "-c",
                    "release",
                    "--package-path",
                    "p",
                    "Extract",
                    "--build-path",
                    "x"
                ]),
                "/s"
            ),
            argv(&[
                "swift",
                "run",
                "--scratch-path",
                "/s",
                "-c",
                "release",
                "--package-path",
                "p",
                "Extract",
                "--build-path",
                "x"
            ]),
            "an option's value isn't the executable's name"
        );
        assert_eq!(
            scratch_path(
                &argv(&["swift", "run", "--experimental-explicit-module-build", "Extract", "--skip-build"]),
                "/s"
            ),
            argv(&[
                "swift",
                "run",
                "--scratch-path",
                "/s",
                "--experimental-explicit-module-build",
                "Extract",
                "--skip-build"
            ]),
            "a flag takes no value, so the next argument is the executable's name"
        );
        assert_eq!(
            scratch_path(&argv(&["swift", "run", "--", "--scratch-path"]), "/s"),
            argv(&["swift", "run", "--scratch-path", "/s", "--", "--scratch-path"]),
            "after --, the executable's arguments"
        );
    }

    #[test]
    fn a_package_build_without_a_directory_outside_the_repository_fails() {
        let run = argv(&["swift", "run", "Extract"]);
        assert!(built_in(&run, true, None).is_err());
        assert_eq!(*built_in(&run, false, None).unwrap(), run[..], "not a custom extractor's package");
        for named in [
            argv(&["swift", "run", "--scratch-path", "own", "Extract"]),
            argv(&["swift", "run", "--skip-build", "Extract"]),
        ] {
            assert_eq!(*built_in(&named, true, None).unwrap(), named[..], "{named:?}");
        }
        assert_eq!(
            *built_in(&run, true, Some(Path::new("/cache"))).unwrap(),
            argv(&[
                "swift",
                "run",
                "--scratch-path",
                &Path::new("/cache").join(SCRATCH).to_string_lossy(),
                "Extract"
            ])[..]
        );
    }

    #[test]
    fn only_a_bare_swift_run_takes_the_package() {
        assert!(runs_package(&argv(&["swift", "run", "--package-path", "p"])));
        assert!(!runs_package(&argv(&["swift", "extract.swift"])));
        assert!(!runs_package(&argv(&["swift"])));
        assert!(!runs_package(&argv(&["/usr/bin/swift", "run"])));
    }

    #[test]
    fn a_source_build_copies_its_checkouts_package_under_the_mirrors_name() {
        let base = tempfile::tempdir().unwrap();
        let package = package_in(Some(base.path())).unwrap().expect("this checkout's package");
        assert_eq!(package.file_name().unwrap(), PACKAGE);
        assert!(package.join("Package.swift").is_file());
        assert!(package.join("Sources/ProjectionsExtractor/Extractor.swift").is_file());
        assert!(!package.join("Conformance").exists(), "only the package's own targets");
        assert_eq!(package_in(Some(base.path())).unwrap(), Some(package), "verified and reused");
    }
}
