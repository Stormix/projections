//! The file an extractor publishes its one document to (`.decisions/0070-extractor-result-file.md`): named in the
//! request's `result`, in a private directory made for one attempt outside the analyzed tree, and read once the
//! extractor and every process it started have ended. An extractor that publishes nothing is read from stdout, as
//! before.

use std::{collections::BTreeMap, fs, io::Read, path::Path};

use anyhow::{Result, anyhow};
use serde_json::{Value, json};

/// The result's name in its directory; the extractor writes [`TEMPORARY`] beside it and renames it.
const NAME: &str = "extraction.json";

/// What an extractor writes before it renames it to [`NAME`]: still there, the result was never committed.
const TEMPORARY: &str = "extraction.json.tmp";

/// The directory a result is published in, inside its private one.
const DIRECTORY: &str = "result";

/// The inner directory's mode: anyone who reaches it, which the private one around it limits to its owner, may write it.
#[cfg(unix)]
const SHARED_MODE: u32 = 0o777;

/// What a regular file in the result directory is, in [`overrun`](ResultFile::overrun)'s words.
const FILE_KIND: &str = "a file";

/// A regular file in the result directory that is neither the result nor its temporary file.
const ANOTHER_FILE: &str = "another file";

/// What an entry in the result directory is when it is no file, directory or link.
const OTHER_KIND: &str = "something that is no regular file";

/// Why a result directory the runner can no longer read is an overrun: what it holds can't be bounded.
const UNREADABLE: &str = "made its result directory unreadable to the runner";

/// What an entry of the kind `kind` is, in the runner's words.
fn kind_of(kind: &fs::FileType) -> &'static str {
    if kind.is_symlink() {
        "a link"
    } else if kind.is_dir() {
        "a directory"
    } else if kind.is_file() {
        FILE_KIND
    } else {
        OTHER_KIND
    }
}

/// Where a container sees the result's directory, mounted read-write.
pub(super) const CONTAINER_DIRECTORY: &str = "/result";

/// One attempt's result: the directory it is published in, inside a private one, both removed when this is dropped, and
/// the most bytes it may hold.
pub(super) struct ResultFile {
    _private: super::temporary::Temporary,
    directory: std::path::PathBuf,
    max_bytes: u64,
}

impl ResultFile {
    /// A fresh private directory (`0700`) in `parent`, holding the one a result of at most `max_bytes` is published in,
    /// or `None` when they can't be made: the extractor then writes its document to stdout, as one that doesn't read
    /// `result` does. The inner directory is open to anyone who reaches it, which only its owner can: a container
    /// engine whose user namespace maps the extractor's user away from the owner, as rootless Podman's does, writes it.
    pub(super) fn new(parent: &Path, max_bytes: u64) -> Option<Self> {
        let private = super::temporary::Temporary::new(parent)?;
        let directory = private.path().join(DIRECTORY);
        fs::create_dir(&directory).ok()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&directory, fs::Permissions::from_mode(SHARED_MODE)).ok()?;
        }
        Some(Self {
            _private: private,
            directory,
            max_bytes,
        })
    }

    /// [`ResultFile::new`] for an extractor of `definition` run with `environment`: in its temporary directory's
    /// parent, outside the analyzed tree, bounded by the definition's `execution.maxOutputBytes`.
    pub(super) fn for_extractor(definition: &Value, environment: &BTreeMap<String, String>) -> Option<Self> {
        // Absolute, whatever the granted temporary directory says: the request and a container's mount name it whole.
        let parent = std::path::absolute(super::temporary::parent(environment)).ok()?;
        Self::new(&parent, super::limits::output_bytes(definition))
    }

    /// The directory the result is published in, which a container mounts.
    pub(super) fn directory(&self) -> &Path {
        &self.directory
    }

    /// The request's `result`, naming the file by its path on this machine.
    fn on_host(&self) -> Value {
        self.field(&self.directory().join(NAME).to_string_lossy())
    }

    /// The request's `result`, naming the file where a container sees it, its directory mounted at [`CONTAINER_DIRECTORY`].
    pub(super) fn in_container(&self) -> Value {
        self.field(&format!("{CONTAINER_DIRECTORY}/{NAME}"))
    }

    fn field(&self, file: &str) -> Value {
        json!({"file": file, "maxBytes": self.max_bytes})
    }

    /// The most the result directory may hold while the extractor runs: the result and its temporary file, each at most
    /// the larger of its bounds.
    fn capacity(&self) -> u64 {
        self.max_bytes.max(super::constants::MAX_FAILURE_REPORT_BYTES).saturating_mul(2)
    }

    /// The per-file size limit a container runs with (`--ulimit fsize`), in bytes: the most the result directory may
    /// hold, and never less than its `/tmp` already allows ([`super::constants::MIN_CONTAINER_FILE_BYTES`]).
    pub(super) fn container_file_bytes(&self) -> u64 {
        self.capacity().max(super::constants::MIN_CONTAINER_FILE_BYTES)
    }

    /// Removes what a container left in the result directory that this process's user can't: under rootless Podman, a
    /// directory the extractor made is owned by a user its namespace maps the extractor's to, which only Podman's own
    /// namespace (`podman unshare`) may remove. Best effort, after the container is gone; the directory itself goes when
    /// this is dropped.
    pub(super) fn clear_mapped(
        &self,
        runner: &super::Runner,
        engine: &str,
        cwd: &Path,
        environment: &std::collections::BTreeMap<String, String>,
    ) {
        let podman = Path::new(engine).file_stem().is_some_and(|stem| stem == "podman");
        let entries: Vec<_> = fs::read_dir(&self.directory).into_iter().flatten().flatten().collect();
        if !podman || entries.iter().all(|entry| entry.file_type().is_ok_and(|kind| kind.is_file())) {
            return;
        }
        let mut argv = vec![engine.to_owned(), "unshare".into(), "rm".into(), "-rf".into(), "--".into()];
        argv.extend(entries.iter().map(|entry| entry.path().to_string_lossy().into_owned()));
        let _ = runner.run_argv(&argv, cwd, None, super::constants::CLEANUP_TIMEOUT_MS, environment);
    }

    /// Why the result directory holds what no result does, if it does: anything but the result and its temporary file,
    /// each a regular file, or more than they may hold together, or a directory the runner can no longer read. Said in
    /// the runner's words alone, never a name the extractor chose, since a failure's reason is shared
    /// (`.decisions/0034-failure-summaries-are-the-sdks-words.md`). Only what the directory lists is counted: a file
    /// deleted while still open isn't, which only a filesystem quota would bound.
    fn overrun(&self) -> Option<String> {
        let Ok(entries) = fs::read_dir(&self.directory) else {
            return Some(UNREADABLE.to_owned());
        };
        let mut held = 0u64;
        for entry in entries {
            let Ok(entry) = entry else {
                return Some(UNREADABLE.to_owned());
            };
            let kind = entry.file_type().map_or(OTHER_KIND, |kind| kind_of(&kind));
            let name = entry.file_name();
            if kind != FILE_KIND {
                return Some(format!("wrote {kind} to the result directory, where only its result may be"));
            } else if name != NAME && name != TEMPORARY {
                return Some(format!(
                    "wrote {ANOTHER_FILE} to the result directory, where only its result may be"
                ));
            }
            held = held.saturating_add(entry.metadata().map_or(0, |metadata| metadata.len()));
        }
        let capacity = self.capacity();
        (held > capacity).then(|| format!("wrote more to the result directory than a result may hold ({capacity} bytes)"))
    }

    /// The document the extractor published, once it and its descendants have ended; `None` when it published nothing.
    /// Fails for a directory holding what no result does ([`Self::overrun`]), a result left uncommitted, one that is a
    /// link or not a regular file, one over its bound, and one that isn't exactly one JSON document.
    pub(super) fn take(&self) -> Result<Option<Vec<u8>>> {
        // What a writer that ended between two looks left there counts as much as what the watch saw.
        if let Some(why) = self.overrun() {
            return Err(anyhow!("The extractor {why}"));
        }
        read(self.directory(), self.max_bytes)
    }
}

/// A running extractor's result directory, looked at every [`super::constants::RESULT_WATCH_MS`] at most, so one that
/// writes more there than a result may hold is stopped while it runs, not only found once it has ended.
pub(super) struct Watch<'a> {
    result: Option<&'a ResultFile>,
    next: std::time::Instant,
}

impl<'a> Watch<'a> {
    pub(super) fn new(result: Option<&'a ResultFile>) -> Self {
        Self {
            result,
            next: std::time::Instant::now(),
        }
    }

    /// Why the process `argv` runs must stop, if its result directory now holds what no result does.
    pub(super) fn check(&mut self, argv: &[String]) -> Option<anyhow::Error> {
        let result = self.result?;
        let now = std::time::Instant::now();
        if now < self.next {
            return None;
        }
        self.next = now + std::time::Duration::from_millis(super::constants::RESULT_WATCH_MS);
        let why = result.overrun()?;
        Some(anyhow!("{} {why}", super::process::program_name(argv)))
    }
}

/// Names `result`, if there is one, in `request`, by its path on this machine.
pub(super) fn name_in(request: &mut Value, result: Option<&ResultFile>) {
    if let Some(result) = result {
        request["result"] = result.on_host();
    }
}

/// What a process that was given `result` comes to once it and its descendants have ended: with a published result,
/// that document becomes what `read` kept, and what it wrote to stdout is only log, added to the run's `log` and returned
/// to show; so it is too when the runner `stopped` it, which reads no result, or when publishing failed. Without a
/// result, `read` is stdout as before, except that one that `succeeded` writing nothing there failed to publish its
/// result. Returns what to show of stdout as log, if it was only log, and why the process failed, if publishing failed
/// it.
pub(super) fn settle(
    result: Option<&ResultFile>,
    read: &mut super::output::Bounded,
    log: Option<&Path>,
    (stopped, succeeded): (bool, bool),
    program: impl Fn() -> String,
) -> (Option<Vec<u8>>, Option<anyhow::Error>) {
    let Some(result) = result else {
        return (None, None);
    };
    // Stopped by the runner, it published nothing it finished: a container may still be writing until it is removed.
    if stopped {
        return (Some(only_log(read, log, Vec::new())), None);
    }
    match result.take() {
        Ok(Some(document)) => (Some(only_log(read, log, document)), None),
        Ok(None) if succeeded && read.failure.is_none() && read.kept.trim_ascii().is_empty() => {
            (None, Some(anyhow!("{} exited without publishing a result", program())))
        }
        Ok(None) => (None, None),
        Err(error) => (Some(only_log(read, log, Vec::new())), Some(error)),
    }
}

/// Takes what `read` kept of stdout as only log, added to the run's `log`, its length no failure, `document` in its
/// place; returns what to show of it.
fn only_log(read: &mut super::output::Bounded, log: Option<&Path>, document: Vec<u8>) -> Vec<u8> {
    let (whole, shown) = super::output::as_log(read, super::process::SHOWN_BYTES, log);
    if let Some(log) = log {
        super::output::append_to_log(log, &whole);
    }
    read.kept = document;
    read.failure = None;
    read.overflow = None;
    shown
}

/// [`ResultFile::take`] of the result in `directory`, of at most `max_bytes`.
fn read(directory: &Path, max_bytes: u64) -> Result<Option<Vec<u8>>> {
    let path = directory.join(NAME);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return if fs::symlink_metadata(directory.join(TEMPORARY)).is_ok() {
                Err(anyhow!(
                    "The extractor left an incomplete result: it wrote {TEMPORARY} but never renamed it to {NAME}"
                ))
            } else {
                Ok(None)
            };
        }
        Err(error) => return Err(anyhow!("The extractor's result can't be read: {error}")),
    };
    if metadata.file_type().is_symlink() {
        return Err(anyhow!("The extractor's result is a link, not a file it wrote"));
    } else if !metadata.is_file() {
        return Err(anyhow!("The extractor's result is not a regular file"));
    }
    // A failure report has a bound of its own: one saying the extraction was too large is larger than the smallest.
    let reports = super::constants::MAX_FAILURE_REPORT_BYTES;
    let mut bytes = Vec::new();
    fs::File::open(&path)
        .and_then(|file| file.take(max_bytes.max(reports).saturating_add(1)).read_to_end(&mut bytes))
        .map_err(|error| anyhow!("The extractor's result can't be read: {error}"))?;
    let size = || fs::metadata(&path).map_or(bytes.len() as u64, |metadata| metadata.len());
    let too_large = |size: u64| anyhow!("The extractor's result exceeds execution.maxOutputBytes ({max_bytes} bytes): it is {size} bytes");
    if bytes.len() as u64 > max_bytes.max(reports) {
        return Err(too_large(size()));
    }
    let report = one_document(&bytes)?;
    if report && bytes.len() as u64 > reports {
        return Err(anyhow!(
            "The extractor's failure report exceeds {reports} bytes, the most one may hold: it is {} bytes",
            size()
        ));
    } else if !report && bytes.len() as u64 > max_bytes {
        return Err(too_large(size()));
    }
    Ok(Some(bytes))
}

/// Whether `bytes`, exactly one JSON document surrounded by nothing but whitespace, are a failure report: an object with
/// the `failure` the protocol reserves, however its key is spelled. Read in one pass, its values ignored.
fn one_document(bytes: &[u8]) -> Result<bool> {
    serde_json::from_slice::<Shape>(bytes).map(|Shape(report)| report).map_err(|error| {
        anyhow!(
            "The extractor's result is truncated or invalid JSON at byte {}",
            offset(bytes, &error)
        )
    })
}

/// Any JSON value, and whether it is an object with a `failure`.
struct Shape(bool);

impl<'de> serde::Deserialize<'de> for Shape {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        deserializer.deserialize_any(ShapeVisitor)
    }
}

/// Reads any JSON value as a [`Shape`].
struct ShapeVisitor;

impl<'de> serde::de::Visitor<'de> for ShapeVisitor {
    type Value = Shape;

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a JSON value")
    }

    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> std::result::Result<Shape, A::Error> {
        let mut report = false;
        while let Some(key) = map.next_key::<std::borrow::Cow<'de, str>>()? {
            report |= key == "failure";
            map.next_value::<serde::de::IgnoredAny>()?;
        }
        Ok(Shape(report))
    }

    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Shape, A::Error> {
        while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
        Ok(Shape(false))
    }

    fn visit_bool<E>(self, _: bool) -> std::result::Result<Shape, E> {
        Ok(Shape(false))
    }

    fn visit_i64<E>(self, _: i64) -> std::result::Result<Shape, E> {
        Ok(Shape(false))
    }

    fn visit_u64<E>(self, _: u64) -> std::result::Result<Shape, E> {
        Ok(Shape(false))
    }

    fn visit_f64<E>(self, _: f64) -> std::result::Result<Shape, E> {
        Ok(Shape(false))
    }

    fn visit_str<E>(self, _: &str) -> std::result::Result<Shape, E> {
        Ok(Shape(false))
    }

    fn visit_unit<E>(self) -> std::result::Result<Shape, E> {
        Ok(Shape(false))
    }
}

/// The byte of `bytes` where `error` was found, from its line and column, both counted in bytes from 1; a document cut
/// short is found at its end.
fn offset(bytes: &[u8], error: &serde_json::Error) -> usize {
    if error.is_eof() {
        return bytes.len();
    }
    let line_start = bytes
        .iter()
        .enumerate()
        .filter(|(_, byte)| **byte == b'\n')
        .nth(error.line().saturating_sub(2))
        .map_or(0, |(at, _)| if error.line() > 1 { at + 1 } else { 0 });
    (line_start + error.column().saturating_sub(1)).min(bytes.len())
}

/// Where the result's directory is, for a mount: the host's path, which must not hold a comma.
pub(super) fn mount_source(directory: &Path) -> Result<&str> {
    let text = directory
        .to_str()
        .ok_or_else(|| anyhow!("The result directory's path is not UTF-8"))?;
    anyhow::ensure!(!text.contains(','), "The result directory's path must not contain a comma");
    Ok(text)
}

/// The path `directory`'s result has in it.
#[cfg(test)]
fn file_in(directory: &Path) -> std::path::PathBuf {
    directory.join(NAME)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXTRACTION: &str = r#"{"protocolVersion":0,"entities":[],"relationships":[]}"#;

    fn read_text(directory: &Path, max_bytes: u64) -> std::result::Result<Option<String>, String> {
        read(directory, max_bytes)
            .map(|bytes| bytes.map(|bytes| String::from_utf8(bytes).unwrap()))
            .map_err(|error| error.to_string())
    }

    #[test]
    fn a_published_result_is_read_whole_and_nothing_published_is_none() {
        let directory = tempfile::tempdir().unwrap();
        assert_eq!(read_text(directory.path(), 1000), Ok(None));
        fs::write(file_in(directory.path()), format!(" {EXTRACTION}\n")).unwrap();
        assert_eq!(read_text(directory.path(), 1000), Ok(Some(format!(" {EXTRACTION}\n"))));
    }

    #[test]
    fn a_result_directory_holding_what_no_result_does_is_an_overrun() {
        let parent = tempfile::tempdir().unwrap();
        let result = ResultFile::new(parent.path(), 10).unwrap();
        let directory = result.directory().to_owned();
        assert_eq!(result.overrun(), None);
        fs::write(directory.join(TEMPORARY), EXTRACTION).unwrap();
        fs::write(directory.join(NAME), EXTRACTION).unwrap();
        assert_eq!(result.overrun(), None);
        // Together, the two may hold no more than twice the larger bound.
        let capacity = result.capacity();
        fs::write(directory.join(TEMPORARY), vec![b' '; usize::try_from(capacity).unwrap()]).unwrap();
        assert!(result.overrun().unwrap().contains(&format!("({capacity} bytes)")));
        fs::remove_file(directory.join(TEMPORARY)).unwrap();
        // Said in the runner's words: never a name the extractor chose.
        fs::create_dir(directory.join("pj-canary-name")).unwrap();
        assert_eq!(
            result.overrun().unwrap(),
            "wrote a directory to the result directory, where only its result may be"
        );
        fs::remove_dir(directory.join("pj-canary-name")).unwrap();
        fs::write(directory.join("pj-canary-name"), "").unwrap();
        assert_eq!(
            result.overrun().unwrap(),
            "wrote another file to the result directory, where only its result may be"
        );
        fs::remove_file(directory.join("pj-canary-name")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::remove_file(directory.join(NAME)).unwrap();
            std::os::unix::fs::symlink("/etc/hosts", directory.join(NAME)).unwrap();
            assert_eq!(
                result.overrun().unwrap(),
                "wrote a link to the result directory, where only its result may be"
            );
            fs::remove_file(directory.join(NAME)).unwrap();
            // A directory it can't read is an overrun too: what it holds can't be bounded.
            fs::set_permissions(&directory, fs::Permissions::from_mode(0o000)).unwrap();
            let unreadable = result.overrun();
            fs::set_permissions(&directory, fs::Permissions::from_mode(0o777)).unwrap();
            assert_eq!(unreadable.as_deref(), Some(UNREADABLE));
        }
        // A container's per-file limit is never below what its /tmp holds.
        assert_eq!(result.container_file_bytes(), super::super::constants::MIN_CONTAINER_FILE_BYTES);
    }

    #[test]
    fn a_relative_temporary_directory_still_names_an_absolute_result_file() {
        let here = tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap();
        let relative = here.path().file_name().unwrap().to_string_lossy().into_owned();
        let environment = BTreeMap::from([("TMPDIR".to_owned(), relative)]);
        let result = ResultFile::for_extractor(&serde_json::json!({}), &environment).unwrap();
        assert!(Path::new(result.on_host()["file"].as_str().unwrap()).is_absolute());
        assert!(result.directory().starts_with(here.path()));
    }

    #[test]
    fn a_temporary_file_never_renamed_is_an_incomplete_result() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join(TEMPORARY), &EXTRACTION[..10]).unwrap();
        let error = read_text(directory.path(), 1000).unwrap_err();
        assert!(error.contains("left an incomplete result"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_or_a_directory_is_never_a_result() {
        let directory = tempfile::tempdir().unwrap();
        let elsewhere = directory.path().join("elsewhere.json");
        fs::write(&elsewhere, EXTRACTION).unwrap();
        std::os::unix::fs::symlink(&elsewhere, file_in(directory.path())).unwrap();
        let error = read_text(directory.path(), 1000).unwrap_err();
        assert!(error.contains("is a link"), "{error}");
        fs::remove_file(file_in(directory.path())).unwrap();
        fs::create_dir(file_in(directory.path())).unwrap();
        let error = read_text(directory.path(), 1000).unwrap_err();
        assert!(error.contains("not a regular file"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_is_not_a_regular_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = std::ffi::CString::new(file_in(directory.path()).to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
        let error = read_text(directory.path(), 1000).unwrap_err();
        assert!(error.contains("not a regular file"), "{error}");
    }

    #[test]
    fn a_result_over_its_bound_says_how_large_it_is() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(file_in(directory.path()), EXTRACTION).unwrap();
        let bound = EXTRACTION.len() as u64 - 1;
        let error = read_text(directory.path(), bound).unwrap_err();
        assert_eq!(
            error,
            format!(
                "The extractor's result exceeds execution.maxOutputBytes ({bound} bytes): it is {} bytes",
                EXTRACTION.len()
            )
        );
        assert!(read_text(directory.path(), bound + 1).is_ok());
    }

    #[test]
    fn a_failure_report_has_a_bound_of_its_own_whatever_the_extraction_s() {
        let directory = tempfile::tempdir().unwrap();
        let report = r#"{"protocolVersion":0,"failure":{"summary":"The extraction is 120 bytes, more than the 20 the runner reads"}}"#;
        fs::write(file_in(directory.path()), report).unwrap();
        assert_eq!(read_text(directory.path(), 20), Ok(Some(report.to_owned())));
        // The largest a report may be is one the SDK's reader reads, so it keeps its reason.
        let bound = super::super::constants::MAX_FAILURE_REPORT_BYTES as usize;
        let frame = r#"{"protocolVersion":0,"failure":{"summary":""}}"#.len();
        let largest = |extra: usize| {
            format!(
                r#"{{"protocolVersion":0,"failure":{{"summary":"{}"}}}}"#,
                "x".repeat(bound - frame + extra)
            )
        };
        assert_eq!(largest(0).len(), bound);
        assert!(projections_extractor_sdk::read_failure_report(largest(0).as_bytes()).is_some());
        fs::write(file_in(directory.path()), largest(0)).unwrap();
        assert!(read_text(directory.path(), 20).is_ok());
        // Past it, a report is too large whether the extraction's bound is smaller or larger.
        fs::write(file_in(directory.path()), largest(1)).unwrap();
        let error = read_text(directory.path(), 20).unwrap_err();
        assert!(error.contains("exceeds execution.maxOutputBytes (20 bytes)"), "{error}");
        let error = read_text(directory.path(), 64 * 1024 * 1024).unwrap_err();
        assert!(error.contains(&format!("failure report exceeds {bound} bytes")), "{error}");
    }

    #[test]
    fn a_result_that_is_not_one_json_document_names_the_byte() {
        let directory = tempfile::tempdir().unwrap();
        for (written, at) in [
            (&EXTRACTION[..20], 20),
            ("", 0),
            ("   ", 3),
            ("{\"a\":}", 5),
            (&format!("{EXTRACTION}\n{EXTRACTION}") as &str, EXTRACTION.len() + 1),
            (&format!("{EXTRACTION} x") as &str, EXTRACTION.len() + 1),
        ] {
            fs::write(file_in(directory.path()), written).unwrap();
            let error = read_text(directory.path(), 1000).unwrap_err();
            assert_eq!(
                error,
                format!("The extractor's result is truncated or invalid JSON at byte {at}"),
                "{written:?}"
            );
        }
    }

    #[test]
    fn the_directory_is_inside_a_private_one_and_removed_with_its_result() {
        let parent = tempfile::tempdir().unwrap();
        let result = ResultFile::new(parent.path(), 10).unwrap();
        let directory = result.directory().to_owned();
        let private = directory.parent().unwrap().to_owned();
        assert!(private.starts_with(parent.path()) && directory.is_dir());
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 0);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!((mode(&private), mode(&directory)), (0o700, 0o777));
        }
        assert_eq!(result.on_host()["file"], directory.join(NAME).to_string_lossy().as_ref());
        assert_eq!(
            result.in_container(),
            serde_json::json!({"file": "/result/extraction.json", "maxBytes": 10})
        );
        fs::write(directory.join(NAME), EXTRACTION).unwrap();
        drop(result);
        assert!(!private.exists());
    }
}
