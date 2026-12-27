//! Publishing the extractor's one document, the extraction or a failure report
//! (`.decisions/0070-extractor-result-file.md`): to the file the request names in `result`, written beside it and
//! renamed to it once, so nothing else the process prints can mix with it; else to stdout, as the runner reads it from
//! an extractor that doesn't publish one.

use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Where the request this process read asked for the document ([`remember`]), for a failure before it became a context.
static READ: OnceLock<Option<Target>> = OnceLock::new();

/// Remembers where `request`, the one this process read, asks for the document.
pub(crate) fn remember(request: &Value) {
    let _ = READ.set(Target::of(request));
}

/// Where the request this process read asked for the document, if it named a file.
pub(crate) fn remembered() -> Option<Target> {
    READ.get().and_then(Clone::clone)
}

/// Where the runner asked for the document: the request's `result`.
#[derive(Clone)]
pub(crate) struct Target {
    file: PathBuf,
    pub(crate) max_bytes: u64,
}

impl Target {
    /// The request's `result`, when it names a file the SDK can publish to.
    pub(crate) fn of(request: &Value) -> Option<Self> {
        let result = request.get("result")?;
        let file = Path::new(result.get("file")?.as_str()?);
        let max_bytes = result.get("maxBytes")?.as_u64().filter(|bytes| *bytes >= 1)?;
        file.is_absolute().then(|| Self {
            file: file.to_owned(),
            max_bytes,
        })
    }

    /// Writes `document` to `<file>.tmp`, which must not exist, closes it and renames it to the file the runner reads.
    fn write(&self, document: &[u8]) -> std::io::Result<()> {
        let mut temporary = self.file.clone().into_os_string();
        temporary.push(".tmp");
        let temporary = PathBuf::from(temporary);
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        // Readable by anyone who reaches it, which the private directory the runner puts it in limits to the runner, whose
        // user a container engine may map the extractor's away from (rootless Podman's does).
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o644);
        let mut file = options.open(&temporary)?;
        // Its mode as said, whatever the umask took from it.
        #[cfg(unix)]
        file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o644))?;
        file.write_all(document)?;
        drop(file);
        fs::rename(&temporary, &self.file)
    }
}

/// Publishes `document`, whole: to `target`'s file, or to `stdout` without one.
pub(crate) fn publish(target: Option<&Target>, document: &[u8], stdout: &mut impl Write) -> std::io::Result<()> {
    match target {
        Some(target) => target.write(document),
        None => stdout.write_all(document).and_then(|()| stdout.flush()),
    }
}
