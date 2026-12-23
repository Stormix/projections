//! Whether an extraction failed for a package of the repository that isn't built: the compiler couldn't find a type
//! definition file or module (TS2688, TS2307) one of the revision's packages builds, or the failure names a file where
//! one's build puts its output. No install makes that, so the failure says it needs a build ([`note`]), as explore's
//! build need rule does ([`crate::explore::unbuilt_output`]), rather than blaming the packages the run borrowed.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use crate::explore::Missing;

use super::constants::MOST_MISSING_READ;
use super::placement::Placement;

/// What the TypeScript compiler says it couldn't find, by name: a `compilerOptions.types` entry (TS2688) or a module
/// (TS2307).
static NAMED: LazyLock<Option<regex::Regex>> = LazyLock::new(|| {
    regex::Regex::new(
        r"Cannot find type definition file for '([^'\n]+)'|Cannot find module '([^'\n]+)' or its corresponding type declarations",
    )
    .ok()
});

/// A file a tool says isn't there, quoted: Node's `Cannot find module '/…'` (never the `imported from '/…'` after it,
/// which is), the compiler's `File '/…' not found`, or a system error's `no such file or directory, open '/…'`.
static MISSING_FILE: LazyLock<Option<regex::Regex>> =
    LazyLock::new(|| regex::Regex::new(r"(?:Cannot find module|File|no such file or directory, [a-z]+) '([^'\n]+)'").ok());

/// What explains a failed extraction's `error` that the extractor can't know, apart from a partial clone's fetches: that
/// it needs a build ([`note`]), whatever packages the run borrowed, else what it borrowed.
pub(super) fn or_borrowed(placement: &Placement, error: &anyhow::Error) -> Option<String> {
    note(placement, error).or_else(|| placement.borrowed.clone())
}

/// What a failed extraction's `error` means when it couldn't find a package's build output, in the revision `placement`
/// put on disk: that it needs a build. `None` otherwise, or when prepare steps that would have run didn't
/// ([`super::unprepared`] says so).
fn note(placement: &Placement, error: &anyhow::Error) -> Option<String> {
    let root = placement.root.as_deref().filter(|_| placement.unprepared.is_none())?;
    let said: Vec<String> = error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .filter(|failure| !failure.timed_out() && !failure.is_git())
        .flat_map(|failure| {
            let reported = super::reasons::structured(failure).map(|failed| failed.to_string());
            reported.into_iter().chain([failure.stderr()])
        })
        .collect();
    let prefixes = prefixes(root, placement.checkout.as_deref());
    let missing = missing(&said, &prefixes);
    if missing.is_empty() {
        return None;
    }
    let files = listing(placement.files.as_ref()?.path());
    let missing: Vec<Missing<'_>> = missing.iter().map(Named::missing).collect();
    crate::explore::unbuilt_output(root, &files, &missing).map(|unbuilt| unbuilt.note())
}

/// What a failure names as missing.
#[derive(Debug, PartialEq, Eq)]
enum Named {
    /// A `compilerOptions.types` entry.
    TypesEntry(String),
    /// A module specifier.
    Module(String),
    /// A file, relative to the revision.
    File(String),
}

impl Named {
    fn missing(&self) -> Missing<'_> {
        match self {
            Self::TypesEntry(entry) => Missing::TypesEntry(entry),
            Self::Module(specifier) => Missing::Module(specifier),
            Self::File(file) => Missing::File(file),
        }
    }
}

/// What `said` names as missing, at most [`MOST_MISSING_READ`]: a file made relative to the revision (by the first of
/// `prefixes` it is under), and none outside it.
fn missing(said: &[String], prefixes: &[PathBuf]) -> Vec<Named> {
    let (Some(named), Some(missing_file)) = (NAMED.as_ref(), MISSING_FILE.as_ref()) else {
        return Vec::new();
    };
    let names = said
        .iter()
        .flat_map(|text| named.captures_iter(text))
        .filter_map(|found| match (found.get(1), found.get(2)) {
            (Some(entry), _) => Some(Named::TypesEntry(entry.as_str().to_owned())),
            (None, Some(module)) => Some(Named::Module(module.as_str().to_owned())),
            (None, None) => None,
        });
    let files = said
        .iter()
        .flat_map(|text| missing_file.captures_iter(text))
        .filter_map(|found| found.get(1))
        .filter_map(|found| relative(Path::new(found.as_str()), prefixes))
        .map(Named::File);
    names.chain(files).take(MOST_MISSING_READ).collect()
}

/// The directories an absolute path a tool names may be under: the revision's, and where its installed packages are,
/// each as given and as the file system resolves it.
fn prefixes(root: &Path, checkout: Option<&Path>) -> Vec<PathBuf> {
    [Some(root), checkout]
        .into_iter()
        .flatten()
        .flat_map(|directory| [Some(directory.to_path_buf()), directory.canonicalize().ok()])
        .flatten()
        .collect()
}

/// `path`, absolute, relative to the first of `prefixes` it is under, `/`-separated.
fn relative(path: &Path, prefixes: &[PathBuf]) -> Option<String> {
    if !path.is_absolute() {
        return None;
    }
    let inside = prefixes.iter().find_map(|prefix| path.strip_prefix(prefix).ok())?;
    let parts: Vec<String> = inside
        .components()
        .map(|component| component.as_os_str().to_string_lossy().into_owned())
        .collect();
    Some(parts.join("/")).filter(|relative| !relative.is_empty())
}

/// The revision's own files, repository-relative: the JSON array `listing` holds. None when it can't be read, so the
/// failure keeps its own reason.
fn listing(listing: &Path) -> Vec<String> {
    std::fs::read(listing)
        .ok()
        .and_then(|text| serde_json::from_slice(&text).ok())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_failure_names_missing_is_read_from_the_compiler_and_from_quoted_paths_in_the_revision() {
        let prefixes = [PathBuf::from("/revision"), PathBuf::from("/working")];
        let said = [
            "TS2688: Cannot find type definition file for '@acme/types/globals'.".to_owned(),
            "src/a.ts:1:1 - error TS2307: Cannot find module '@acme/core' or its corresponding type declarations.\nError: Cannot find module '/working/node_modules/@acme/core/dist/index.js' imported from '/revision/packages/app/dist/main.js'".to_owned(),
            "Error: Cannot find module 'vitest' imported from '/revision/packages/core/dist/index.js'".to_owned(),
        ];
        let found = missing(&said, &prefixes);
        assert_eq!(
            found[..2],
            [
                Named::TypesEntry("@acme/types/globals".to_owned()),
                Named::Module("@acme/core".to_owned()),
            ]
        );
        // These paths are absolute only where `/` starts one.
        #[cfg(unix)]
        assert_eq!(found[2..], [Named::File("node_modules/@acme/core/dist/index.js".to_owned())]);
    }
}
