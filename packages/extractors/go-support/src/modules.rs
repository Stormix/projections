//! The module cache the runner gives Go extractions (Projections' own, trimmed to
//! a budget), given what the user's own already holds.

use super::user_setting;
use anyhow::Result;
use projections_extractor_sdk::{Context, TOOLCHAIN_CACHES};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Whether `variable` names a toolchain cache the runner keeps (Projections' own,
/// trimmed to a budget) rather than one the user set and granted: the runner lists
/// it in [`TOOLCHAIN_CACHES`].
pub(crate) fn runner_cache(cx: &Context, variable: &str) -> bool {
    cx.environment(&[])
        .get(TOOLCHAIN_CACHES)
        .is_some_and(|names| names.split(',').any(|name| name == variable))
}

/// Gives the runner's module cache what the user's own (where `go env GOMODCACHE`
/// puts it for their Go configuration) holds of the module versions the `sums`
/// files name (`go.sum`, `go.work.sum`): each version's `.info` and `.mod`, and
/// for one named whole its `.zip` and `.ziphash`, where they are missing
/// ([`publish`]), with the checksum database records Go cached
/// ([`copy_checksums`]). Go reads these from its module cache before asking a
/// proxy, so a module the user already downloaded and verified is never fetched
/// or asked about again. Nothing that decides which versions exist or how others
/// are fetched changes: `GOPROXY`, `GOPRIVATE`, `GONOPROXY`, `GONOSUMDB`,
/// `GOSUMDB`, `GOFLAGS` and `.netrc` or `GOAUTH` are left alone, and a version list
/// still comes from the proxy. Best effort: a file not given is only fetched.
pub(crate) fn seed(cx: &Context, cwd: &Path, executable: &str, env: &BTreeMap<String, String>, sums: &[PathBuf]) -> Result<()> {
    let Some(runner) = cx.environment(&[]).get("GOMODCACHE").cloned() else {
        return Ok(());
    };
    let Some(user) = user_setting(cx, cwd, executable, env, "GOMODCACHE")? else {
        return Ok(());
    };
    let (from, to) = (
        Path::new(&user).join("cache").join("download"),
        Path::new(&runner).join("cache").join("download"),
    );
    if user == runner || !from.is_dir() {
        return Ok(());
    }
    for ((module, version), whole) in named(sums) {
        let directory: PathBuf = module.split('/').map(escaped).collect::<PathBuf>().join("@v");
        let version = escaped(&version);
        let extensions: &[&str] = if whole {
            &["info", "mod", "zip", "ziphash"]
        } else {
            &["info", "mod"]
        };
        for extension in extensions {
            give(&from, &to, &directory.join(format!("{version}.{extension}")));
        }
    }
    // A Go allowed to switch toolchains (`GOTOOLCHAIN` other than `local`) downloads the one `go.mod` asks for as a
    // module, `golang.org/toolchain`, into the module cache: the user's download of it, for any platform, is given too.
    if env.get("GOTOOLCHAIN").is_none_or(|toolchain| toolchain != "local") {
        let directory = Path::new("golang.org").join("toolchain").join("@v");
        for version in toolchains(sums) {
            let prefix = format!("v0.0.1-go{version}.");
            for entry in fs::read_dir(from.join(&directory)).into_iter().flatten().flatten() {
                if entry.file_name().to_string_lossy().starts_with(&prefix) {
                    give(&from, &to, &directory.join(entry.file_name()));
                }
            }
        }
    }
    copy_checksums(&from.join("sumdb"), &to.join("sumdb"));
    Ok(())
}

/// Gives the runner's download directory `to` the user's `file` from `from`, where it is missing. Go replaces a
/// version's `.zip`, `.mod` and `.info` whole, by renaming, so the user's can be shared; it rewrites a `.ziphash` in
/// place, so that is copied ([`publish`]).
fn give(from: &Path, to: &Path, file: &Path) {
    let (source, target) = (from.join(file), to.join(file));
    let directory = target.parent().unwrap_or(to);
    if source.is_file() && fs::symlink_metadata(&target).is_err() && fs::create_dir_all(directory).is_ok() {
        let shared = file.extension().is_none_or(|extension| extension != "ziphash");
        let _ = publish(&source, &target, shared);
    }
}

/// The Go versions whose toolchain the modules beside `sums` (their `go.mod` or `go.work`) may switch to: their
/// `toolchain go<version>` directive, else their `go <version>`.
fn toolchains(sums: &[PathBuf]) -> Vec<String> {
    let mut versions = Vec::new();
    for sum in sums {
        let Some(directory) = sum.parent() else { continue };
        let manifest = match sum.file_name().is_some_and(|name| name == "go.work.sum") {
            true => "go.work",
            false => "go.mod",
        };
        let Ok(text) = fs::read_to_string(directory.join(manifest)) else {
            continue;
        };
        let directive = |name: &str| super::toolchain::directive(&text, name);
        let version = directive("toolchain")
            .and_then(|toolchain| toolchain.strip_prefix("go"))
            .or_else(|| directive("go"));
        if let Some(version) = version.filter(|version| super::toolchain::valid(version))
            && !versions.iter().any(|known| known == version)
        {
            versions.push(version.to_owned());
        }
    }
    versions
}

/// The checksum files that name the module versions a load of the module in
/// `directory` may need: its `go.sum` and, when a `go.work` in it or a directory
/// above it within `root` makes it part of a workspace, the workspace's
/// `go.work.sum` and each member module's `go.sum`.
pub(crate) fn sums(root: &Path, directory: &Path) -> Vec<PathBuf> {
    let mut sums = vec![directory.join("go.sum")];
    let workspace = directory
        .ancestors()
        .take_while(|ancestor| ancestor.starts_with(root))
        .find(|ancestor| ancestor.join("go.work").is_file());
    if let Some(workspace) = workspace {
        sums.push(workspace.join("go.work.sum"));
        // A go.work it can't read names no more members: their versions are only fetched.
        if let Ok(go_work) = fs::read_to_string(workspace.join("go.work")) {
            let members = members_of(&go_work)
                .into_iter()
                .filter_map(|member| within(root, &workspace.join(member)));
            sums.extend(members.map(|member| member.join("go.sum")));
        }
    }
    sums
}

/// `path` with its `.` and `..` resolved as written, when that stays within `root`:
/// a workspace member elsewhere is no business of the repository's.
pub(crate) fn within(root: &Path, path: &Path) -> Option<PathBuf> {
    let mut resolved = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                resolved.pop().then_some(())?;
            }
            component => resolved.push(component),
        }
    }
    resolved.starts_with(root).then_some(resolved)
}

/// The member module directories a `go.work` file's `use` directives name, relative
/// to it, both `use ./a` and `use ( ./a ./b )`. An absolute one is left out:
/// it is outside the repository.
pub(crate) fn members_of(go_work: &str) -> Vec<String> {
    let mut members = Vec::new();
    let mut block = false;
    for line in go_work.lines() {
        let line = line.split("//").next().unwrap_or_default().trim();
        let member = match (block, line.strip_prefix("use")) {
            (true, _) if line == ")" => {
                block = false;
                continue;
            }
            (true, _) => line,
            (false, Some(rest)) if rest.trim() == "(" => {
                block = true;
                continue;
            }
            (false, Some(rest)) if rest.starts_with(char::is_whitespace) => rest.trim(),
            _ => continue,
        };
        let member = member.trim_matches(|character| character == '"' || character == '`');
        // `/elsewhere` is relative on Windows, which has no drive in it, but still not inside the workspace.
        let path = Path::new(member);
        if !member.is_empty() && path.is_relative() && !path.has_root() && !member.starts_with(['/', '\\']) {
            members.push(member.to_owned());
        }
    }
    members
}

/// The module versions `sums` name, each once: its path, version, and whether a
/// line names it whole (its files) rather than only its `go.mod`.
fn named(sums: &[PathBuf]) -> BTreeMap<(String, String), bool> {
    let mut named = BTreeMap::new();
    for text in sums.iter().filter_map(|file| fs::read_to_string(file).ok()) {
        for line in text.lines() {
            let mut fields = line.split_whitespace();
            let (Some(module), Some(version)) = (fields.next(), fields.next()) else {
                continue;
            };
            let (version, whole) = match version.strip_suffix("/go.mod") {
                Some(version) => (version, false),
                None => (version, true),
            };
            // Each names files in both module caches: only what Go itself accepts, nothing that could lead out of them.
            if !module_path(module) || !module_version(version) {
                continue;
            }
            *named.entry((module.to_owned(), version.to_owned())).or_default() |= whole;
        }
    }
    named
}

/// Whether `module` is a module path as Go accepts one: `/`-separated elements of
/// ASCII letters, digits and `-._~`, none empty or beginning or ending with a dot,
/// so it never names `.`, `..` or a directory outside a module cache.
fn module_path(module: &str) -> bool {
    module.split('/').all(|element| {
        !element.is_empty()
            && !element.starts_with('.')
            && !element.ends_with('.')
            && element
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || "-._~".contains(character))
    })
}

/// Whether `version` is a module version as Go writes one in `go.sum`: `v`, then
/// ASCII letters, digits and `-.+`, with no `..`.
fn module_version(version: &str) -> bool {
    version.starts_with('v')
        && !version.contains("..")
        && version
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "-.+".contains(character))
}

/// A module path element or version as Go's module cache spells it: each capital
/// letter as `!` and its lower case, so paths differing in case stay apart on
/// case-insensitive file systems.
fn escaped(text: &str) -> String {
    let mut spelled = String::with_capacity(text.len());
    for character in text.chars() {
        if character.is_ascii_uppercase() {
            spelled.push('!');
            spelled.push(character.to_ascii_lowercase());
        } else {
            spelled.push(character);
        }
    }
    spelled
}

/// Copies each file below `from`, the checksum database records Go cached in the
/// user's module cache (lookups and tiles, which it reads before asking the
/// database), to the same place below `to` where it is missing. They are copied,
/// never linked: Go rewrites a record in place when it fetches one again, which
/// would write to the user's. Best effort: a record not copied is only asked for
/// again.
fn copy_checksums(from: &Path, to: &Path) {
    for entry in fs::read_dir(from).into_iter().flatten().flatten() {
        let (source, target) = (entry.path(), to.join(entry.file_name()));
        let Ok(metadata) = fs::symlink_metadata(&source) else { continue };
        if metadata.is_dir() {
            copy_checksums(&source, &target);
        } else if metadata.is_file() && fs::symlink_metadata(&target).is_err() && fs::create_dir_all(to).is_ok() {
            let _ = publish(&source, &target, false);
        }
    }
}

/// Puts `source` at `target`: when `share`, a link to it (no extra disk), else, or
/// where it can't be linked, a private copy, made beside `target` first
/// ([`staging`]) and linked into place whole. Never writes to a `target` that
/// exists: another cell may have just put it there, and it may be the user's.
pub(crate) fn publish(source: &Path, target: &Path, share: bool) -> std::io::Result<()> {
    let linked = if share {
        fs::hard_link(source, target)
    } else {
        Err(std::io::Error::from(std::io::ErrorKind::Unsupported))
    };
    match linked {
        Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => {
            let (staged, mut file) = staging(target)?;
            let published = std::io::copy(&mut fs::File::open(source)?, &mut file)
                .and_then(|_| file.sync_all())
                .and_then(|()| fs::hard_link(&staged, target));
            drop(file);
            let _ = fs::remove_file(&staged);
            match published {
                Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => Err(error),
                _ => Ok(()),
            }
        }
        _ => Ok(()),
    }
}

/// A new file beside `target`, created exclusively and named for this call alone, so no other copy writes to it.
pub(crate) fn staging(target: &Path) -> std::io::Result<(PathBuf, fs::File)> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    loop {
        let call = NEXT.fetch_add(1, Ordering::Relaxed);
        let staged = target.with_file_name(format!(".{name}.{}-{call}.projections-copy", std::process::id()));
        match fs::OpenOptions::new().write(true).create_new(true).open(&staged) {
            Ok(file) => return Ok((staged, file)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
}
