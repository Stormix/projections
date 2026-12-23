//! Where a custom renderer's `@githubnext/projections-sdk` comes from: the GitHub
//! release of this CLI's version, a directory of `npm pack` tarballs, or the
//! source checkout of a development build; and whether a renderer package's
//! version is this CLI's.

use super::matching_sdk::this_matching_sdk;
use super::{Report, VERSION};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// A directory holding an `npm pack` tarball of `@githubnext/projections-sdk`
/// (such as one built from a Git submodule), which custom renderers then
/// install from instead of the release.
pub const RENDERER_PACKAGES_VARIABLE: &str = "PROJECTIONS_RENDERER_PACKAGES";
/// The one npm package custom renderers depend on, released with the same
/// version as this CLI. Until npm publishing is approved, each GitHub release
/// attaches its `npm pack` tarball, which renderers depend on by URL.
pub const RENDERER_PACKAGE: &str = "@githubnext/projections-sdk";
/// The renderer package's name before it was renamed [`RENDERER_PACKAGE`].
pub const FORMER_RENDERER_PACKAGE: &str = "@githubnext/projections";
/// Where GitHub releases' assets download from.
const RELEASES: &str = "https://github.com/githubnext/projections/releases/download";
/// Where `npm run tools -- install` packs `@githubnext/projections-sdk` in a source
/// checkout, relative to it. The name never changes, so `file:` references to it
/// stay valid across updates.
pub const CHECKOUT_TARBALL: &str = "dist/dogfood/githubnext-projections-sdk.tgz";

/// The source checkout a development build runs from: the checkout this
/// executable was built from (`packages/cli/`'s grandparent at compile time), when the running
/// executable is inside it (`packages/cli/dist/` or `target/`, possibly through a symlink
/// such as `~/.local/bin/projections`) and it still holds the package. Released
/// executables, built elsewhere and installed outside any checkout, have none.
pub fn source_checkout() -> Option<PathBuf> {
    let executable = projections_extractor_sdk::canonical(&std::env::current_exe().ok()?).ok()?;
    checkout_for(&executable, Path::new(env!("CARGO_MANIFEST_DIR")))
}

pub(super) fn checkout_for(executable: &Path, cli_directory: &Path) -> Option<PathBuf> {
    // Without Windows' \\?\ prefix, which a file: specifier can't hold.
    let root = projections_extractor_sdk::canonical(cli_directory.parent()?.parent()?).ok()?;
    if !executable.starts_with(root.join("packages").join("cli").join("dist")) && !executable.starts_with(root.join("target")) {
        return None;
    }
    let manifest: Value = serde_json::from_str(&fs::read_to_string(root.join("packages").join("sdk").join("package.json")).ok()?).ok()?;
    (manifest["name"] == RENDERER_PACKAGE).then_some(root)
}

/// Why a development build of `version` can't give a custom renderer its `@githubnext/projections-sdk`: it runs
/// outside the source checkout it was built from (`checkout` is `None`) and `PROJECTIONS_RENDERER_PACKAGES` names no
/// pack (`packages` is false), so the only source left is a release of its version, which a development build's
/// `<next>-dev.<commit>` never has. With the fix: pack the SDK in that checkout and point the variable at it. `None` for
/// a release, or when the SDK has another source.
pub fn unreleased_sdk(version: &str, checkout: Option<&Path>, packages: bool) -> Option<String> {
    (version.contains("-dev.") && checkout.is_none() && !packages).then(|| {
        format!(
            "This projections executable is a development build ({version}) running outside the source checkout it was \
             built from, and no release has the {RENDERER_PACKAGE} version a custom renderer needs for it. To give it \
             one, pack the SDK in that checkout (npm run build --workspace packages/sdk && npm pack --workspace \
             packages/sdk --pack-destination DIR) and set {RENDERER_PACKAGES_VARIABLE}=DIR, the directory holding the \
             tarball. Or use a released projections"
        )
    })
}

/// Whether this process has a pack directory for custom renderers' SDK ([`RENDERER_PACKAGES_VARIABLE`]).
pub fn packages_directory_set() -> bool {
    std::env::var_os(RENDERER_PACKAGES_VARIABLE).is_some_and(|directory| !directory.is_empty())
}

/// A `file:` specifier for `to` from the directory `from` (both absolute): relative
/// when they share a directory below the filesystem root (a project next to the
/// checkout), else absolute. Always `/`-separated.
pub fn file_specifier(from: &Path, to: &Path) -> String {
    use std::path::Component;
    let (from, to) = (without_verbatim_prefix(from), without_verbatim_prefix(to));
    let from: Vec<Component> = from.components().collect();
    let to: Vec<Component> = to.components().collect();
    let roots = from.iter().take_while(|part| !matches!(part, Component::Normal(_))).count();
    let common = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    let name = |part: &Component| part.as_os_str().to_string_lossy().replace('\\', "/");
    if common > roots {
        let mut parts = vec!["..".to_owned(); from.len() - common];
        parts.extend(to[common..].iter().map(name));
        format!("file:{}", parts.join("/"))
    } else {
        let root: String = to[..roots.min(to.len())].iter().map(name).collect();
        let rest: Vec<String> = to[roots.min(to.len())..].iter().map(name).collect();
        format!("file:{root}{}", rest.join("/"))
    }
}

/// `path` without the `\\?\` prefix Windows' canonical paths have before a drive letter, so a
/// path spelled either way compares and prints as the drive path a `file:` specifier holds.
fn without_verbatim_prefix(path: &Path) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// `npm pack`'s file name for `@githubnext/projections-sdk` at `version`.
pub(super) fn tarball_name(version: &str) -> String {
    format!("{}-{version}.tgz", RENDERER_PACKAGE.trim_start_matches('@').replace('/', "-"))
}

/// The tarball of `@githubnext/projections-sdk` for a build reporting `version` in the pack directory `directory`: the
/// one packed with that version itself when there is one (a development build's `<next>-dev.<commit>`, which gives each
/// build's tarball a name of its own, so a lockfile written against an earlier build's can't meet different contents
/// under the same name), else the one `npm pack` names for the package's own version.
pub(super) fn directory_tarball(directory: &Path, version: &str) -> PathBuf {
    let own = directory.join(tarball_name(version));
    if own.is_file() {
        own
    } else {
        directory.join(tarball_name(VERSION))
    }
}

/// The URL of `@githubnext/projections-sdk`'s tarball attached to the release of
/// `version`: what a renderer's `package.json` depends on.
pub fn release_tarball(version: &str) -> String {
    format!("{RELEASES}/v{version}/{}", tarball_name(version))
}

/// Where a custom renderer's `@githubnext/projections-sdk` comes from.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum PackageSource {
    /// The tarball attached to this CLI's release.
    #[default]
    Release,
    /// A tarball in the directory `PROJECTIONS_RENDERER_PACKAGES` names;
    /// `vendored` when it was outside the repository, so the renderer package
    /// holds a copy.
    Directory { specifier: String, vendored: bool },
    /// The tarball `npm run tools -- install` packs in this development build's
    /// source checkout; `vendored` as for [`PackageSource::Directory`].
    Checkout {
        tarball: PathBuf,
        specifier: String,
        vendored: bool,
    },
}

impl PackageSource {
    /// What `init` says about where the custom renderer in `package` (its directory, as shown) gets
    /// `@githubnext/projections-sdk` from, and how to update it; empty when there's nothing to add.
    pub fn note(&self, package: &str) -> String {
        match self {
            PackageSource::Release => format!(
                "\nThe renderer installs {RENDERER_PACKAGE} from this CLI's release, {}. If you can't download release assets, build it from a Git submodule instead; see projections help init.\n",
                release_tarball(env!("CARGO_PKG_VERSION"))
            ),
            PackageSource::Directory { specifier, vendored: true } => format!(
                "\nThe renderer installs {RENDERER_PACKAGE} from {specifier}, a copy of the tarball in {RENDERER_PACKAGES_VARIABLE}, so it installs from any clone of this repository, such as in CI: commit it with the renderer.\n"
            ),
            PackageSource::Directory { .. } => String::new(),
            PackageSource::Checkout {
                tarball,
                specifier,
                vendored,
            } => {
                let checkout = tarball
                    .ancestors()
                    .nth(3)
                    .map_or_else(String::new, |path| path.display().to_string());
                let build = format!(
                    "\nThis projections executable is a development build from the source checkout {checkout}, so the renderer installs {RENDERER_PACKAGE} from"
                );
                if *vendored {
                    let copy = specifier.trim_start_matches("file:");
                    return format!(
                        "{build} a copy of the tarball packed there, {specifier}, not from npm. The copy installs from any clone of this repository, such as in CI: commit it with the renderer.\nTo update it after a git pull there: run npm run tools -- install --only npm in {checkout}, copy {} over {copy} in {package}, and run npm install ./{copy} there\n",
                        tarball.display()
                    );
                }
                let unpacked = if tarball.is_file() {
                    String::new()
                } else {
                    format!("It isn't packed yet: run npm run tools -- install --only npm in {checkout} first.\n")
                };
                format!(
                    "{build} the tarball packed there ({specifier}), not from npm.\n{unpacked}To update it after a git pull there: npm run tools -- install --only npm --project {package}\n"
                )
            }
        }
    }
}

/// Where a renderer package keeps a copy of a local tarball that lies outside its repository, relative to it.
pub const VENDOR_DIRECTORY: &str = "vendor";

/// The custom renderer's `package.json`, installing `@githubnext/projections-sdk`
/// from a local tarball when `PROJECTIONS_RENDERER_PACKAGES` names a directory
/// holding it, else from a development build's source checkout (`package` is the
/// renderer package's directory, in the repository `root`), else from this CLI's
/// release (the template's dependency).
///
/// A local tarball is named by a path relative to the package, so the renderer
/// installs from any clone of the repository. One outside the repository is
/// copied into the package's `vendor/` first: the second value is the tarball
/// to copy there.
pub(super) fn renderer_manifest(
    template: &str,
    checkout: Option<&Path>,
    root: &Path,
    package: &Path,
    report: &mut Report,
) -> Result<(String, Option<PathBuf>)> {
    let Some(directory) = std::env::var_os(RENDERER_PACKAGES_VARIABLE) else {
        let Some(checkout) = checkout else {
            return Ok((template.to_owned(), None));
        };
        let tarball = checkout.join(CHECKOUT_TARBALL);
        // Not packed yet: nothing to copy, so it refers to the checkout until `npm run tools -- install` packs it.
        let (specifier, vendor) = if tarball.is_file() {
            local_tarball(root, package, &tarball)
        } else {
            (file_specifier(package, &tarball), None)
        };
        let mut manifest: Value = serde_json::from_str(template)?;
        manifest["dependencies"][RENDERER_PACKAGE] = json!(specifier);
        report.renderer_package = PackageSource::Checkout {
            tarball,
            specifier,
            vendored: vendor.is_some(),
        };
        return Ok((crate::json_text::render(&manifest, Some(template), &[])?, vendor));
    };
    let directory = projections_extractor_sdk::canonical(Path::new(&directory))
        .with_context(|| format!("{RENDERER_PACKAGES_VARIABLE} must name a directory holding an npm pack tarball"))?;
    let mut manifest: Value = serde_json::from_str(template)?;
    let tarball = directory_tarball(&directory, crate::VERSION);
    ensure!(
        tarball.is_file(),
        "{} has no {}; create it with npm pack --workspace packages/sdk",
        directory.display(),
        tarball_name(VERSION)
    );
    let (specifier, vendor) = local_tarball(root, package, &tarball);
    manifest["dependencies"][RENDERER_PACKAGE] = json!(specifier);
    let mut overrides = Map::new();
    overrides.insert(RENDERER_PACKAGE.to_owned(), json!(specifier));
    manifest["overrides"] = Value::Object(overrides);
    report.renderer_package = PackageSource::Directory {
        specifier,
        vendored: vendor.is_some(),
    };
    Ok((
        crate::json_text::render(&manifest, Some(template), &["dependencies", "overrides"])?,
        vendor,
    ))
}

/// The `file:` specifier for a local `tarball` from the renderer `package` in the repository `root`: relative to it
/// when the repository holds the tarball, else `vendor/<file>` with the tarball to copy there.
pub(super) fn local_tarball(root: &Path, package: &Path, tarball: &Path) -> (String, Option<PathBuf>) {
    let inside = |path: &Path, directory: &Path| without_verbatim_prefix(path).starts_with(without_verbatim_prefix(directory));
    let canonical = projections_extractor_sdk::canonical(tarball).unwrap_or_else(|_| tarball.to_path_buf());
    if inside(&canonical, root) {
        return (file_specifier(package, &canonical), None);
    }
    let file = tarball
        .file_name()
        .map_or_else(String::new, |name| name.to_string_lossy().into_owned());
    // Copied from the path it was found at, so the copy keeps the name the specifier gives it, even through a symlink.
    (format!("file:{VENDOR_DIRECTORY}/{file}"), Some(tarball.to_path_buf()))
}

/// Why the renderer package in `package`, in the repository `root` (shown as
/// `shown`), won't install `@githubnext/projections-sdk` on another machine: it
/// depends on it by a `file:` path that is absolute or leads out of the
/// repository, such as into a CLI checkout or cache. `None` otherwise.
pub fn machine_specific_dependency(package: &Path, root: &Path, shown: &str) -> Option<String> {
    let manifest: Value = serde_json::from_str(&fs::read_to_string(package.join("package.json")).ok()?).ok()?;
    let place = |specifier: &str| {
        let path = specifier.strip_prefix("file:")?;
        let drive = path.as_bytes().get(1) == Some(&b':') && path.as_bytes()[0].is_ascii_alphabetic();
        if path.starts_with(['/', '\\']) || drive {
            Some("an absolute path on this machine")
        } else if !lexical(&package.join(path)).starts_with(lexical(root)) {
            Some("a path outside the repository")
        } else {
            None
        }
    };
    // Each entry, the first that only this machine has: a portable dependency may sit beside an override that isn't.
    let (specifier, place) = ["dependencies", "devDependencies", "overrides"]
        .iter()
        .filter_map(|field| manifest[field][RENDERER_PACKAGE].as_str())
        .find_map(|specifier| place(specifier).map(|place| (specifier, place)))?;
    let path = specifier.trim_start_matches("file:");
    let file = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let unoverride = unoverride(&manifest);
    Some(format!(
        "{shown} depends on {RENDERER_PACKAGE} at {specifier}, {place}, so it won't install from another clone, such as in CI: copy the tarball into {shown}/{VENDOR_DIRECTORY}/ and run {unoverride}npm install ./{VENDOR_DIRECTORY}/{file} there, or depend on a release's tarball (projections help init)"
    ))
}

/// The command that drops the renderer package's override of `@githubnext/projections-sdk`, with `&&` after it, when
/// its manifest has one, as `init` writes for a pack in `PROJECTIONS_RENDERER_PACKAGES`: npm refuses to install a
/// dependency its override contradicts, so a fix that installs another tarball drops it first. Empty otherwise.
fn unoverride(manifest: &Value) -> String {
    if manifest["overrides"].get(RENDERER_PACKAGE).is_some() {
        format!("npm pkg delete \"overrides.{RENDERER_PACKAGE}\" && ")
    } else {
        String::new()
    }
}

/// What needs fixing in the renderer package in `package`, in the repository
/// `root` (shown as `shown`): a machine-specific dependency
/// ([`machine_specific_dependency`]) and a version that isn't this CLI's
/// ([`version_mismatch`]), as one message. `None` when neither.
pub fn renderer_package_problems(package: &Path, root: &Path, shown: &str) -> Option<String> {
    let messages: Vec<String> = [machine_specific_dependency(package, root, shown), version_mismatch(package, shown)]
        .into_iter()
        .flatten()
        .collect();
    (!messages.is_empty()).then(|| messages.join(". "))
}

/// `path` with `.` and `..` resolved by name, without reading the filesystem: a `file:` path may name a tarball this
/// machine doesn't have.
fn lexical(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut resolved = PathBuf::new();
    for part in without_verbatim_prefix(path).components() {
        match part {
            Component::CurDir => (),
            Component::ParentDir => {
                resolved.pop();
            }
            other => resolved.push(other),
        }
    }
    resolved
}

/// The `@githubnext/projections-sdk` version the renderer package in `package`
/// uses: the one installed in its `node_modules`, else the one its dependency
/// names (a versioned tarball, such as a release's, or a version range).
/// `None` when it has no such dependency, or depends on an unversioned tarball
/// (a development build's) that isn't installed.
pub fn renderer_package_version(package: &Path) -> Option<String> {
    let read = |path: PathBuf| -> Option<Value> { serde_json::from_str(&fs::read_to_string(path).ok()?).ok() };
    let installed = package.join("node_modules").join(RENDERER_PACKAGE).join("package.json");
    if let Some(version) = read(installed).and_then(|manifest| manifest["version"].as_str().map(str::to_owned)) {
        return Some(version);
    }
    let manifest = read(package.join("package.json"))?;
    let specifier = ["dependencies", "devDependencies"]
        .iter()
        .find_map(|field| manifest[field][RENDERER_PACKAGE].as_str())?;
    let prefix = tarball_name("");
    let prefix = prefix.trim_end_matches(".tgz");
    let version = match specifier.rsplit(['/', '\\', ':']).next() {
        Some(file) if file.ends_with(".tgz") => file.strip_prefix(prefix)?.strip_suffix(".tgz")?,
        _ => specifier.trim_start_matches(['^', '~', '=', 'v']),
    };
    let numeric = version.split(['-', '+']).next()?.split('.').collect::<Vec<_>>();
    (numeric.len() == 3
        && numeric
            .iter()
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit())))
    .then(|| version.to_owned())
}

/// Why the renderer package in `package` (shown as `shown`) still depends on
/// [`FORMER_RENDERER_PACKAGE`], with the one-line fix that deletes each entry of
/// it and installs the renamed package; `None` when it doesn't.
/// Its subpaths are unchanged, so its imports need only the new name.
fn former_package(package: &Path, shown: &str) -> Option<String> {
    let manifest: Value = serde_json::from_str(&fs::read_to_string(package.join("package.json")).ok()?).ok()?;
    // Every entry goes, or npm still fetches the former one: a renderer scaffolded from a local pack overrides it too.
    let keys: Vec<String> = ["dependencies", "devDependencies", "overrides"]
        .into_iter()
        .filter(|field| manifest[field].get(FORMER_RENDERER_PACKAGE).is_some())
        .map(|field| format!("\"{field}.{FORMER_RENDERER_PACKAGE}\""))
        .collect();
    (!keys.is_empty()).then(|| {
        let install = this_matching_sdk().install(shown);
        format!(
            "{shown} depends on {FORMER_RENDERER_PACKAGE}, which was renamed {RENDERER_PACKAGE}: {}run npm pkg delete {} && npm install {} there, and replace {FORMER_RENDERER_PACKAGE}/ with {RENDERER_PACKAGE}/ in its imports",
            install.first.map_or_else(String::new, |first| format!("{first}, then ")),
            keys.join(" "),
            install.specifier
        )
    })
}

/// Why the renderer package in `package` (shown as `shown`) depends on a release tarball no release has: one of a
/// development build's version, which a development build outside its checkout wrote. `None` otherwise.
fn unreleased_dependency(package: &Path, shown: &str) -> Option<String> {
    let manifest: Value = serde_json::from_str(&fs::read_to_string(package.join("package.json")).ok()?).ok()?;
    // Either field may hold it.
    let specifier = ["dependencies", "devDependencies"]
        .into_iter()
        .filter_map(|field| manifest[field][RENDERER_PACKAGE].as_str())
        .find(|specifier| specifier.starts_with(RELEASES) && specifier.contains("-dev."))?;
    Some(format!(
        "{shown} depends on {specifier}, which no release has, as a development build's version is never released, so npm install fails: depend on a tarball npm pack --workspace packages/sdk packs in the checkout that build came from, or on a release's"
    ))
}

/// A version without a development build's suffix: `npm run tools -- install`
/// packs `0.2.1-dev.<commit>` from a checkout whose CLI is `0.2.0`, and whose
/// development build reports `0.2.1-dev.<commit>` too (see [`crate::version`]).
fn released(version: &str) -> &str {
    version.split_once("-dev.").map_or(version, |(release, _)| release)
}

/// Why the renderer package in `package` (shown as `shown`) needs updating:
/// it still depends on the package's former name ([`former_package`]) or on a
/// release that doesn't exist ([`unreleased_dependency`]), or its
/// `@githubnext/projections-sdk` isn't this CLI's version, and the two release
/// together.
pub fn version_mismatch(package: &Path, shown: &str) -> Option<String> {
    if let Some(message) = former_package(package, shown).or_else(|| unreleased_dependency(package, shown)) {
        return Some(message);
    }
    let version = renderer_package_version(package)?;
    let sdk = released(&version);
    // `npm run tools -- install` packs the SDK as the next release's development version, even from a release's
    // checkout, whose CLI reports the release itself.
    let packed_here = version.contains("-dev.") && sdk == crate::NEXT_RELEASE;
    (sdk != VERSION && sdk != released(crate::VERSION) && !packed_here).then(|| {
        let install = this_matching_sdk().install(shown);
        let manifest: Value = fs::read_to_string(package.join("package.json"))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or(Value::Null);
        format!(
            "{shown} uses {RENDERER_PACKAGE} {version}, but this projections is {}; they release together, so {}run {}npm install {} there (projections help init)",
            crate::VERSION,
            install.first.map_or_else(String::new, |first| format!("{first}, then ")),
            unoverride(&manifest),
            install.specifier
        )
    })
}
