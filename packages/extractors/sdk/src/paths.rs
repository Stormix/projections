use crate::{parse_json, strings};
use anyhow::{Context, Result, bail, ensure};
use regex::Regex;
use serde_json::Value;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// The characters that separate path segments: `/`, and on Windows also `\`.
/// Elsewhere `\` and `:` are ordinary file-name characters, as Git and the
/// file system treat them.
pub(crate) const SEPARATORS: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };

/// The characters that separate a path a tool recorded in a file it exported:
/// `/` and `\` on every platform, since the file may have been exported on
/// Windows and read anywhere.
const EXPORTED_SEPARATORS: &[char] = &['/', '\\'];

/// Whether `path` starts at a root or (on Windows) a drive, so it can't be
/// relative to the repository.
fn rooted(path: &str) -> bool {
    path.starts_with(SEPARATORS) || (cfg!(windows) && path.as_bytes().get(1) == Some(&b':'))
}

pub fn relative_path(relative: &str) -> Result<PathBuf> {
    ensure!(
        !relative.contains('\0') && !rooted(relative),
        "Path must stay within the repository: {relative}"
    );
    let normalized = relative.replace(SEPARATORS, "/");
    let p = Path::new(&normalized);
    ensure!(
        !p.is_absolute()
            && !p
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_))),
        "Path must stay within the repository: {relative}"
    );
    Ok(p.components().filter(|c| !matches!(c, Component::CurDir)).collect())
}

/// Converts `relative` to a `/`-separated repository path (empty for the root,
/// with `.` segments dropped). Fails if `relative` does not stay within the
/// repository. Like [`relative_path`], it treats `\` as a separator only on
/// Windows and keeps it as part of the file name elsewhere.
pub fn repository_path(relative: &str) -> Result<String> {
    Ok(slashed(&relative_path(relative)?))
}

/// Returns `path` with native path separators replaced by `/`. On Windows, `\`
/// becomes `/`; elsewhere it is a file-name character and stays unchanged.
pub fn slashed(path: &Path) -> String {
    path.to_string_lossy().replace(SEPARATORS, "/")
}

/// Returns `recorded`, a path a tool wrote into a file it exported (such as a
/// report or data table the revision holds), with its separators as `/`.
/// Unlike [`slashed`], `\` separates on every platform: the tool may have run
/// on Windows, whatever platform reads its file. Use it only for formats whose
/// paths never hold `\` in a file's name, then check the result stays within
/// the repository ([`project_path`] or [`repository_path`]).
pub fn exported_path(recorded: &str) -> String {
    recorded.replace(EXPORTED_SEPARATORS, "/")
}

/// `relative`, a path in the project `project` (repository-relative, empty for
/// the repository's root), as a repository-relative `/`-separated path, joined
/// lexically: `.` and empty segments drop, and each `..` climbs one directory,
/// out of the project if it must, but never out of the repository. The project
/// itself is `project`; the repository's root is empty.
pub fn project_path(project: &str, relative: &str) -> Result<String> {
    for path in [project, relative] {
        ensure!(
            !path.contains('\0') && !rooted(path),
            "Path must stay within the repository: {relative}"
        );
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in project.split(SEPARATORS).chain(relative.split(SEPARATORS)) {
        match part {
            "" | "." => {}
            ".." => {
                ensure!(parts.pop().is_some(), "Path must stay within the repository: {relative}");
            }
            part => parts.push(part),
        }
    }
    Ok(parts.join("/"))
}

/// Why Windows can't create `filename`: a character it doesn't allow in file
/// names (`:` would write an NTFS alternate data stream, `\` another
/// directory), a trailing dot or space it would drop, or a reserved device
/// name. Defined on every platform so it is tested everywhere; the runner
/// skips such paths on Windows, and so does reading a Git tree there.
pub fn windows_reason(filename: &str) -> Option<String> {
    for segment in filename.split('/') {
        if let Some(character) = segment
            .chars()
            .find(|character| matches!(character, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\\') || u32::from(*character) < 32)
        {
            return Some(format!("Windows doesn't allow {character:?} in file names"));
        }
        if segment.ends_with(['.', ' ']) {
            return Some("Windows drops a trailing dot or space from file names".into());
        }
        let stem = segment.split('.').next().unwrap_or_default().trim_end_matches(' ');
        let reserved = ["CON", "PRN", "AUX", "NUL"].iter().any(|name| stem.eq_ignore_ascii_case(name))
            || ["COM", "LPT"].iter().any(|prefix| {
                stem.len() > 3
                    && stem.is_char_boundary(3)
                    && stem[..3].eq_ignore_ascii_case(prefix)
                    && matches!(&stem[3..], "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
            });
        if reserved {
            return Some(format!("{stem} is a reserved device name on Windows"));
        }
    }
    None
}

pub fn path(root: &Path, relative: &str, allow_final_symlink: bool, allow_missing: bool) -> Result<PathBuf> {
    let relative_path = relative_path(relative)?;
    let components: Vec<_> = relative_path.components().collect();
    let mut cursor = root.to_path_buf();
    for (i, segment) in components.iter().enumerate() {
        cursor.push(segment.as_os_str());
        match fs::symlink_metadata(&cursor) {
            Ok(stat) => {
                ensure!(
                    !stat.file_type().is_symlink() || (allow_final_symlink && i + 1 == components.len()),
                    "Extractor input may not traverse symlinks: {relative}"
                );
                if i + 1 < components.len() {
                    ensure!(stat.is_dir(), "Extractor input parent must be a directory: {relative}");
                }
            }
            Err(e) if allow_missing && e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                return Err(e).with_context(|| format!("Cannot access extractor input {relative}"));
            }
        }
    }
    Ok(cursor)
}

/// Every regular file and symlink below `root` as repository-relative POSIX paths in
/// byte order, which is Git's index order. Directories are walked without
/// following symlinks.
pub fn repository_files(root: &Path) -> Result<Vec<String>> {
    fn walk(directory: &Path, prefix: &str, files: &mut Vec<String>) -> Result<()> {
        for entry in fs::read_dir(directory).with_context(|| format!("Cannot list {}", directory.display()))? {
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|name| anyhow::anyhow!("Repository path is not UTF-8: {name:?}"))?;
            let relative = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            let kind = entry.file_type()?;
            if kind.is_dir() {
                walk(&entry.path(), &relative, files)?;
            } else if kind.is_file() || kind.is_symlink() {
                files.push(relative);
            }
        }
        Ok(())
    }
    let mut files = vec![];
    walk(root, "", &mut files)?;
    files.sort();
    Ok(files)
}

/// Reads a bounded regular file without following a final symlink.
pub fn read_file(path: &Path, max_bytes: usize) -> Result<Vec<u8>> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    // FILE_FLAG_OPEN_REPARSE_POINT opens a symlink or junction itself, which then
    // fails the regular-file check.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000);
    }
    let file = options.open(path).with_context(|| format!("Cannot open {}", path.display()))?;
    ensure!(file.metadata()?.is_file(), "Not a regular file: {}", path.display());
    bounded(file, path, max_bytes)
}

/// Reads the bounded regular file `relative` below `root` without following a symlink or junction at any component
/// below `root`: each directory is opened relative to the one before it ([`crate::open_beneath`]), so one swapped for
/// a link after the path was checked can't redirect the read. Check the path first with [`path`] for its errors.
/// `root` itself is opened as given: for a project below the repository's root, pass
/// [`crate::Context::repository_root`] and [`crate::Context::repository_path`] so the project's own directories are
/// protected too, as the context's reads ([`crate::Context::read_bytes`]) are.
pub fn read_beneath(root: &Path, relative: &str, max_bytes: usize) -> Result<Vec<u8>> {
    let file = crate::open_beneath(root, relative)?;
    bounded(file, &root.join(relative_path(relative)?), max_bytes)
}

/// The bytes of `file`, a regular file at `path`, at most `max_bytes`.
fn bounded(file: fs::File, path: &Path, max_bytes: usize) -> Result<Vec<u8>> {
    let metadata = file.metadata()?;
    ensure!(metadata.len() <= max_bytes as u64, "{} exceeds {max_bytes} bytes", path.display());
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut std::io::Read::take(file, max_bytes as u64 + 1), &mut bytes)?;
    ensure!(
        bytes.len() <= max_bytes,
        "{} exceeded {max_bytes} bytes while reading",
        path.display()
    );
    Ok(bytes)
}

/// A UTF-8 file below `root`, at most 32 MiB, read as [`read_beneath`] reads one: no link is followed below `root`,
/// which is itself opened as given. [`crate::Context::read_source`] reads from the repository's root instead.
pub fn read_source(root: &Path, relative: &str) -> Result<String> {
    path(root, relative, false, false)?;
    let content = read_beneath(root, relative, 32 * 1024 * 1024)?;
    String::from_utf8(content).with_context(|| format!("Cannot read UTF-8 extractor input {relative}"))
}

/// A JSON file under `root`, parsed by the Engine, ignoring a leading byte
/// order mark as Node, npm and .NET do.
pub fn read_json(root: &Path, relative: &str) -> Result<Value> {
    parse_json(without_bom(&read_source(root, relative)?)).with_context(|| format!("Cannot read JSON input {relative}"))
}

/// `text` without a leading UTF-8 byte order mark, which RFC 8259 lets a JSON
/// parser ignore and some editors write. [`read_json`] and
/// [`crate::Context::read_json`] drop it already; use this for JSON (a lockfile,
/// a package manifest) read another way.
pub fn without_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

// These globs intentionally match the original extractor grammar, not shell braces/classes.
pub fn glob(pattern: &str) -> Result<Regex> {
    let mut source = String::from("^");
    let mut chars = pattern.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' if chars.peek() == Some(&'*') => {
                chars.next();
                if chars.peek() == Some(&'/') {
                    chars.next();
                    source.push_str("(?:.*/)?");
                } else {
                    source.push_str(".*");
                }
            }
            '*' => source.push_str("[^/]*"),
            '?' => source.push_str("[^/]"),
            _ => source.push_str(&regex::escape(&c.to_string())),
        }
    }
    source.push('$');
    Ok(Regex::new(&source)?)
}

pub fn globs(value: Option<&Value>, label: &str) -> Result<Vec<Regex>> {
    match value {
        None => Ok(vec![]),
        Some(v) => strings(v, label)?.iter().map(|s| glob(s)).collect(),
    }
}

pub fn parent(file: &str) -> &str {
    file.rsplit_once('/').map(|(p, _)| p).filter(|s| !s.is_empty()).unwrap_or(".")
}

pub fn basename(file: &str) -> &str {
    file.rsplit('/').next().unwrap_or(file)
}

/// A private build directory, removed on drop.
pub struct Scratch(pub PathBuf);

impl Scratch {
    /// A new directory in the system's temporary directory, outside the examined
    /// revision: build output there never shows in the user's checkout, even when
    /// a stopped extraction can't remove it.
    pub fn temporary(kind: &str) -> Result<Self> {
        Self::new(&canonical(&std::env::temp_dir())?, kind)
    }

    /// A new directory in `base`. On Unix only its owner can enter it.
    pub fn new(base: &Path, kind: &str) -> Result<Self> {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        for attempt in 0..100 {
            let directory = base.join(format!(".projections-{kind}-{}-{stamp}-{attempt}", std::process::id()));
            #[cfg_attr(not(unix), allow(unused_mut))]
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.create(&directory) {
                Ok(()) => return Ok(Self(directory)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
        }
        bail!("Cannot allocate private extractor build directory")
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// [`fs::canonicalize`], without the `\\?\` verbatim prefix Windows adds whenever the
/// ordinary spelling denotes the same path. Tools such as MSBuild can't expand
/// wildcards under verbatim paths, so every path handed to a tool uses this.
pub fn canonical(path: &Path) -> std::io::Result<PathBuf> {
    Ok(simplified(fs::canonicalize(path)?))
}

fn simplified(path: PathBuf) -> PathBuf {
    let Some(text) = path.to_str() else {
        return path;
    };
    let plain = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        if !(rest.len() >= 3 && rest.as_bytes()[1] == b':' && rest.as_bytes()[2] == b'\\') {
            return path;
        }
        rest.to_owned()
    } else {
        return path;
    };
    // The ordinary spelling is limited to MAX_PATH and normalizes some names away.
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4",
        "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    let safe = plain.len() < 260
        && plain.split('\\').skip(1).all(|part| {
            let stem = part.split('.').next().unwrap_or_default();
            !part.ends_with(['.', ' ']) && !part.contains('/') && !reserved.iter().any(|name| stem.eq_ignore_ascii_case(name))
        });
    if safe { PathBuf::from(plain) } else { path }
}

#[cfg(test)]
mod canonical_tests {
    use super::*;

    #[test]
    fn verbatim_paths_are_simplified_only_when_equivalent() {
        let simple = |text: &str| simplified(PathBuf::from(text));
        assert_eq!(simple(r"\\?\C:\Users\me\repo"), PathBuf::from(r"C:\Users\me\repo"));
        assert_eq!(simple(r"\\?\UNC\server\share\x"), PathBuf::from(r"\\server\share\x"));
        for kept in [
            r"\\?\C:\Users\me\trailing.",
            r"\\?\C:\Users\me\NUL.txt",
            r"\\?\Volume{0}\x",
            "/usr/local",
        ] {
            assert_eq!(simple(kept), PathBuf::from(kept), "{kept}");
        }
        let long = format!(r"\\?\C:\{}", "a".repeat(300));
        assert_eq!(simple(&long), PathBuf::from(&long));
    }
}

#[cfg(test)]
mod separator_tests {
    use super::*;

    #[test]
    fn backslashes_and_colons_separate_only_on_windows() {
        let scope = crate::source::scope_path("back\\slash/inner").unwrap();
        if cfg!(windows) {
            assert_eq!(project_path("", "back\\slash.txt").unwrap(), "back/slash.txt");
            assert_eq!(repository_path("./back\\slash.txt").unwrap(), "back/slash.txt");
            assert_eq!(scope, "back/slash/inner");
            assert!(relative_path("c:outside").is_err());
        } else {
            assert_eq!(project_path("back\\slash", "a:b.txt").unwrap(), "back\\slash/a:b.txt");
            assert_eq!(repository_path("./back\\slash/a.txt").unwrap(), "back\\slash/a.txt");
            assert_eq!(slashed(Path::new("back\\slash/a.txt")), "back\\slash/a.txt");
            assert_eq!(scope, "back\\slash/inner");
            assert_eq!(relative_path("c:inside").unwrap(), PathBuf::from("c:inside"));
        }
        // An exported file's paths separate with `\` wherever it is read.
        assert_eq!(exported_path("src\\main\\A.java"), "src/main/A.java");
        assert_eq!(exported_path("src/main/A.java"), "src/main/A.java");
        assert!(project_path("", "../outside").is_err());
        assert!(relative_path("/absolute").is_err());
        assert!(repository_path("../outside").is_err());
        assert_eq!(repository_path(".").unwrap(), "");
    }
}
