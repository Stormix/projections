//! Toolchain caches Projections owns. A toolchain an extractor runs, such as Go,
//! keeps what it builds and downloads in caches that grow with every revision it
//! sees: a sweep compiles a slightly different dependency set for each one, and
//! an older revision downloads the module versions it required then. So instead
//! of the user's own caches (Go's `~/.cache/go-build` and `~/go/pkg/mod`), every
//! extractor the runner starts on this machine gets them in Projections'
//! per-user cache (`toolchains/<directory>`), named in the toolchain's variables
//! (`GOCACHE`, `GOMODCACHE`, `CARGO_TARGET_DIR`). They are kept warm across
//! extractions and sweeps, and trimmed, least recently used entries first, to a
//! size budget between a sweep's revisions and by `projections cache prune`.
//!
//! Not every cache can be shared by every extraction. Go's build cache is keyed
//! by the contents of what it builds, so it can. Cargo decides whether a
//! workspace's own crates are fresh by comparing their files' modification times
//! with its last build, and names them by their path within the workspace, so a
//! target directory shared by two checkouts can take one checkout's build as the
//! other's. Its cache therefore has a directory for each place an extraction
//! builds from that outlives it (the checkout, a workspace) and projection
//! ([`Sharing::Location`]), and an extraction of a temporary copy gets a private
//! one. A custom extractor also gets a directory of its own for its
//! projection, [`EXTRACTOR`], for what it builds and downloads itself
//! ([`Sharing::Projection`]).
//!
//! An extraction holds a [`Lease`] while it runs: a shared lock on the cache
//! (an OS file lock, so other Projections processes see it too) and a place in
//! this process's count of running extractions. A tool may read what it cached
//! moments ago (Go's `go list -export` names files in its cache that the Go
//! helper then reads), so trimming waits until no extraction in this process is
//! running, holds new ones back until it's done, and skips the cache when
//! another process's extraction holds it.
//!
//! Each cache is a [`Kind`]: Go's build cache and module cache, Cargo's target
//! directories and the extractor caches so far, and NuGet's packages would be
//! another. The runner lists the toolchain variables it set in
//! [`TOOLCHAIN_CACHES`], so an extractor can tell them from a cache the user set
//! and granted.

use anyhow::{Context, Result, bail};
use projections_extractor_sdk::{EXTRACTOR_CACHE, TOOLCHAIN_CACHES};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{Condvar, Mutex},
};

mod entries;
use entries::{entries, remove};

/// One toolchain cache Projections keeps.
#[derive(Debug)]
pub struct Kind {
    /// Its key in the configuration's `toolchainCaches` and in reports: `go`.
    pub id: &'static str,
    /// How people name it: `Go build cache`.
    pub title: &'static str,
    /// The directory in the per-user cache that holds its directory: `toolchains`, or `""` for the per-user cache itself.
    pub parent: &'static str,
    /// Its directory under [`Kind::parent`] in the per-user cache.
    pub directory: &'static str,
    /// The variable that points the toolchain at it.
    pub variable: &'static str,
    /// Variables the runner removes, so none the definition grants sends the toolchain's builds elsewhere.
    pub clears: &'static [&'static str],
    /// Whether the runner lists its variables in [`TOOLCHAIN_CACHES`].
    pub listed: bool,
    /// Which extractions share a directory of it.
    pub sharing: Sharing,
    /// The variable that sets its budget in bytes.
    pub budget_variable: &'static str,
    /// Its budget in bytes unless configured.
    pub default_budget: u64,
    /// Whether a value the extractor was granted for its variable wins: a cache the user set and granted is theirs,
    /// used as it is and never trimmed. Otherwise the runner's replaces it.
    pub granted_wins: bool,
    /// Without a cache it can use, whether an extraction gets a private one in its temporary directory, removed with
    /// it. Otherwise the variable is left unset and the toolchain uses the user's own.
    pub private_fallback: bool,
    /// What a trim removes as one entry.
    pub layout: Layout,
}

/// How a cache's entries are laid out, so a trim removes whole ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Layout {
    /// Each file below the cache's own directory (Go's build cache: `00/` to `ff/`), last used when it was last
    /// modified (Go marks the entries it uses). Files in the cache's own directory are kept.
    Files,
    /// Go's module cache: each module version, its extracted directory (`<module>@<version>`) with its download's
    /// `.zip` and `.ziphash` (its `.mod` and `.info` are kept, small and read to resolve the module graph), and each
    /// version control checkout (`cache/vcs/<hash>`). Last used when its directory was last modified: the Go
    /// helper marks the module versions it loads. Go makes them read-only, so a trim makes them writable first.
    Modules,
    /// A directory for each key ([`Sharing`]), removed whole, last used when the runner last marked it (its marker,
    /// `<key>.used`, beside it), else when it was last modified.
    Directories,
}

/// Which extractions share one directory of a cache.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sharing {
    /// Every extraction: the cache's own directory.
    All,
    /// Extractions of one projection that build from the same places ([`Scope::location`]), when those outlive
    /// the extraction: a directory for each, below the cache's. Any other extraction gets a private one.
    Location,
    /// A custom extractor's extractions of one projection ([`Scope::projection`]): a directory for each, below the
    /// cache's. A built-in's get none.
    Projection,
}

/// What decides which directories of the caches an extraction gets ([`Sharing`]).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Scope {
    /// The key of the places the extraction builds from, the examined revision's directory and the program's, with
    /// its projection ([`location_key`]); none when one of them is a temporary copy.
    pub location: Option<String>,
    /// The projection's key ([`projection_key`]), when a custom extractor runs; none for a built-in.
    pub projection: Option<String>,
}

/// Go's build cache (`GOCACHE`), budgeted 2 GiB by default.
pub const GO: Kind = Kind {
    id: "go",
    title: "Go build cache",
    parent: "toolchains",
    directory: "go-build",
    variable: "GOCACHE",
    clears: &[],
    listed: true,
    sharing: Sharing::All,
    budget_variable: "PROJECTIONS_GO_CACHE_BYTES",
    default_budget: 2 * 1024 * 1024 * 1024,
    granted_wins: false,
    private_fallback: true,
    layout: Layout::Files,
};

/// Go's module cache (`GOMODCACHE`), budgeted 4 GiB by default: one revision of a large module needs a few. The Go
/// extractors give it what the user's own module cache holds of the versions `go.sum` names, so nothing already
/// downloaded is fetched again.
pub const GO_MODULES: Kind = Kind {
    id: "goModules",
    title: "Go module cache",
    parent: "toolchains",
    directory: "go-modules",
    variable: "GOMODCACHE",
    clears: &[],
    listed: true,
    sharing: Sharing::All,
    budget_variable: "PROJECTIONS_GO_MODULES_BYTES",
    default_budget: 4 * 1024 * 1024 * 1024,
    granted_wins: true,
    private_fallback: false,
    layout: Layout::Modules,
};

/// Cargo's target directories (`CARGO_TARGET_DIR`; a granted `CARGO_BUILD_BUILD_DIR`, which would take its intermediate
/// files elsewhere, is removed, so they follow the target directory, or a `--target-dir` an extractor passes), budgeted
/// 8 GiB by default: one for each projection and the places it builds from ([`Sharing::Location`]), since Cargo takes a
/// workspace's own crates as fresh by their files' modification times and names them by their path in it. Cargo's
/// registry and Git downloads stay in the user's `CARGO_HOME` with its configuration and credentials: they are named
/// by version and checksum, and Cargo trims them itself.
pub const CARGO_TARGET: Kind = Kind {
    id: "cargoTarget",
    title: "Cargo target cache",
    parent: "toolchains",
    directory: "cargo-target",
    variable: "CARGO_TARGET_DIR",
    clears: &["CARGO_BUILD_BUILD_DIR"],
    listed: true,
    sharing: Sharing::Location,
    budget_variable: "PROJECTIONS_CARGO_TARGET_BYTES",
    default_budget: 8 * 1024 * 1024 * 1024,
    granted_wins: false,
    private_fallback: true,
    layout: Layout::Directories,
};

/// A custom extractor's own cache for its projection ([`EXTRACTOR_CACHE`]), budgeted 4 GiB across projections by
/// default: for what it builds and downloads, such as a harness it compiles against the examined revision, never its
/// extractions.
pub const EXTRACTOR: Kind = Kind {
    id: "extractor",
    title: "Extractor cache",
    parent: "",
    directory: "extractor-caches",
    variable: EXTRACTOR_CACHE,
    clears: &[],
    listed: false,
    sharing: Sharing::Projection,
    budget_variable: "PROJECTIONS_EXTRACTOR_CACHE_BYTES",
    default_budget: 4 * 1024 * 1024 * 1024,
    granted_wins: false,
    private_fallback: true,
    layout: Layout::Directories,
};

/// Every cache Projections keeps for extractors.
pub const KINDS: [&Kind; 4] = [&GO, &GO_MODULES, &CARGO_TARGET, &EXTRACTOR];

/// How many hexadecimal digits of a key name its directory.
const KEY_DIGITS: usize = 32;

/// A cache over its budget is trimmed to this share of it, so it isn't trimmed
/// again after every revision.
const TRIM_TO: (u64, u64) = (3, 4);

impl Kind {
    /// The cache's directory under the per-user cache `base`.
    pub fn path(&self, base: &Path) -> PathBuf {
        base.join(self.parent).join(self.directory)
    }

    fn lock_path(&self, base: &Path) -> PathBuf {
        base.join(self.parent).join(format!("{}.lock", self.directory))
    }

    /// The cache's budget in bytes and where it comes from: its variable, the
    /// user configuration's `toolchainCaches.<id>.budgetBytes`, or the default.
    pub fn budget(&self) -> Result<(u64, &'static str)> {
        if let Ok(value) = std::env::var(self.budget_variable) {
            let bytes = value
                .trim()
                .parse()
                .with_context(|| format!("{} must be a number of bytes, not {value:?}", self.budget_variable))?;
            return Ok((bytes, "environment"));
        }
        self.configured_budget(&crate::workspaces::config()?)
    }

    fn configured_budget(&self, config: &Value) -> Result<(u64, &'static str)> {
        let value = &config["toolchainCaches"][self.id]["budgetBytes"];
        if value.is_null() {
            return Ok((self.default_budget, "default"));
        }
        match value.as_u64() {
            Some(bytes) => Ok((bytes, "config")),
            None => bail!(
                "toolchainCaches.{}.budgetBytes in the user configuration must be a number of bytes, not {value}",
                self.id
            ),
        }
    }

    /// Where the budget comes from and how to change it, for reports.
    pub fn budget_source(&self, source: &str) -> String {
        match source {
            "environment" => format!("as {} sets", self.budget_variable),
            "config" => format!("as toolchainCaches.{}.budgetBytes in config.json sets", self.id),
            _ => format!(
                "by default; {} or toolchainCaches.{}.budgetBytes in config.json changes it",
                self.budget_variable, self.id
            ),
        }
    }
}

/// How many extractions this process is running with leases, and whether a
/// trim is waiting for them or running.
struct Gate {
    running: usize,
    trimming: bool,
}

static GATE: Mutex<Gate> = Mutex::new(Gate {
    running: 0,
    trimming: false,
});
static CHANGED: Condvar = Condvar::new();

/// An extraction's hold on the toolchain caches, released when dropped.
pub struct Lease {
    locks: Vec<crate::file_lock::Held>,
    /// The keyed directories it was given, marked used when it ends.
    used: Vec<PathBuf>,
    /// The custom extractor's cache, when it was given one.
    extractor: Option<PathBuf>,
}

impl Lease {
    /// Points `environment`'s toolchain variables at Projections' caches under
    /// `base`, the directories `scope` chooses ([`Sharing`]), overriding anything
    /// granted unless the cache's [`Kind::granted_wins`], lists those it set in
    /// [`TOOLCHAIN_CACHES`] when they're [`Kind::listed`], and holds them until
    /// dropped. Waits while this process trims them. Without a cache it can use
    /// (no `base`, one it can't prepare or lock, or a [`Sharing::Location`] cache
    /// for a temporary copy), a [`Kind::private_fallback`] variable names a
    /// directory in the extraction's temporary directory (`TMPDIR`), removed with
    /// it, so the toolchain doesn't fall back on the user's own cache; any other
    /// is left unset, as is a [`Sharing::Projection`] cache for a built-in.
    pub fn acquire(base: Option<&Path>, scope: &Scope, environment: &mut BTreeMap<String, String>) -> Self {
        {
            let mut gate = GATE.lock().expect("toolchain cache gate");
            while gate.trimming {
                gate = CHANGED.wait(gate).expect("toolchain cache gate");
            }
            gate.running += 1;
        }
        let mut lease = Self {
            locks: Vec::new(),
            used: Vec::new(),
            extractor: None,
        };
        let mut set = Vec::new();
        for kind in KINDS {
            if kind.granted_wins && environment.contains_key(kind.variable) {
                continue;
            }
            let key = match kind.sharing {
                Sharing::All => Some(None),
                Sharing::Location => scope.location.as_deref().map(Some),
                Sharing::Projection => match scope.projection.as_deref() {
                    Some(key) => Some(Some(key)),
                    None => {
                        environment.remove(kind.variable);
                        continue;
                    }
                },
            };
            // Another process trimming holds the lock only briefly.
            let owned = base.zip(key).and_then(|(base, key)| {
                let lock = prepare(kind, base).ok()?;
                let path = key.map_or_else(|| kind.path(base), |key| kind.path(base).join(key));
                // Cargo makes its target directory itself, so one is never left empty by an extractor that doesn't build.
                if kind.sharing == Sharing::Projection {
                    crate::cache::private_directory(&path).ok()?;
                }
                Some((path, crate::file_lock::Held::shared(lock).ok()?, key.is_some()))
            });
            let path = match owned {
                Some((path, lock, keyed)) => {
                    lease.locks.push(lock);
                    if kind.listed {
                        set.push(kind.variable);
                    }
                    if keyed {
                        lease.used.push(path.clone());
                    }
                    Some(path)
                }
                None if kind.private_fallback => environment.get("TMPDIR").map(|temporary| Path::new(temporary).join(kind.directory)),
                None => None,
            };
            if kind.sharing == Sharing::Projection {
                lease.extractor = path.clone().filter(|path| fs::create_dir_all(path).is_ok());
            }
            match &path {
                Some(path) => environment.insert(kind.variable.into(), path.to_string_lossy().into_owned()),
                None => environment.remove(kind.variable),
            };
            for variable in kind.clears {
                environment.remove(*variable);
            }
        }
        if set.is_empty() {
            environment.remove(TOOLCHAIN_CACHES);
        } else {
            environment.insert(TOOLCHAIN_CACHES.into(), set.join(","));
        }
        lease
    }

    /// The custom extractor's cache directory it was given, its projection's or a private one.
    pub fn extractor_cache(&self) -> Option<&Path> {
        self.extractor.as_deref()
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        // Marked before the locks go, so a trim never takes a directory just used for the least recently used.
        for path in &self.used {
            if path.is_dir() {
                let _ = fs::File::create(marker(path));
            }
        }
        // The file locks go first, so a trim this wakes finds them released.
        self.locks.clear();
        let mut gate = GATE.lock().expect("toolchain cache gate");
        gate.running -= 1;
        CHANGED.notify_all();
    }
}

/// The file whose modification time says when the keyed directory `path` was last used ([`Layout::Directories`]).
fn marker(path: &Path) -> PathBuf {
    path.with_extension("used")
}

/// Creates the cache's directories, private to this user, and opens its lock file.
fn prepare(kind: &Kind, base: &Path) -> Result<fs::File> {
    crate::cache::private_directory(base)?;
    if !kind.parent.is_empty() {
        crate::cache::private_directory(&base.join(kind.parent))?;
    }
    crate::cache::private_directory(&kind.path(base))?;
    Ok(fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(kind.lock_path(base))?)
}

/// The key of a projection: the repository (its Git common directory), the definition's project and the
/// projection's ID. It names the projection's extractor cache.
pub fn projection_key(common_directory: &Path, project: &str, id: &str) -> String {
    digest(&json!([common_directory, project, id]))
}

/// The key of the places an extraction of the projection `projection` ([`projection_key`]) builds from: the examined
/// revision's directory and the program's, each by its path and by what identifies that directory on its file system,
/// so one removed and made again in the same place, as a workspace is, never shares the old one's builds.
pub fn location_key(projection: &str, places: &[&Path]) -> String {
    let places: Vec<Value> = places.iter().map(|place| json!([place, incarnation(place)])).collect();
    digest(&json!([projection, places]))
}

/// What identifies the directory at `path` beyond its path, together with its creation time where the file system
/// records one: its device and inode on Unix, and its volume serial number and file index (the NTFS file ID) on
/// Windows. Creation time alone isn't enough on Windows: NTFS "tunnels" it, giving a file or directory made under a
/// name that was renamed or deleted in the same directory moments before (about 15 seconds) the old one's creation
/// time, so a workspace removed and made again would otherwise get the old one's key. Elsewhere, creation time only.
fn incarnation(path: &Path) -> Value {
    let Ok(metadata) = fs::metadata(path) else { return Value::Null };
    let created = metadata
        .created()
        .ok()
        .and_then(|created| created.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|since| json!([since.as_secs(), since.subsec_nanos()]));
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        json!({"device": metadata.dev(), "inode": metadata.ino(), "created": created})
    }
    #[cfg(windows)]
    {
        let (volume, index) = file_id(path).unzip();
        json!({"volume": volume, "index": index, "created": created})
    }
    #[cfg(not(any(unix, windows)))]
    json!({"created": created})
}

/// The volume serial number and file index of what `path` names, the Windows analogue of device and inode. Std's
/// `MetadataExt::volume_serial_number` and `file_index` are unstable, so they're read from a handle.
#[cfg(windows)]
fn file_id(path: &Path) -> Option<(u32, u64)> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, GetFileInformationByHandle};

    // No access rights are needed to read a file's information, and backup semantics let a directory be opened.
    let file = fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()?;
    let mut information: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: the handle is open for the call and `information` is a valid, writable BY_HANDLE_FILE_INFORMATION.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } == 0 {
        return None;
    }
    let index = (u64::from(information.nFileIndexHigh) << 32) | u64::from(information.nFileIndexLow);
    Some((information.dwVolumeSerialNumber, index))
}

/// The first [`KEY_DIGITS`] hexadecimal digits of the SHA-256 of `value`'s JSON.
fn digest(value: &Value) -> String {
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(value.to_string().as_bytes());
    let mut hex: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
    hex.truncate(KEY_DIGITS);
    hex
}

/// What trimming one cache did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Trimmed {
    pub id: &'static str,
    pub title: &'static str,
    pub path: PathBuf,
    pub budget: u64,
    /// Its size before and after, in bytes.
    pub before: u64,
    pub after: u64,
    /// The entries removed ([`Layout`]).
    pub removed: usize,
    /// What its entries are.
    pub layout: Layout,
    /// Whether another process's extraction was using it, so it was left alone.
    pub busy: bool,
}

impl Trimmed {
    /// What it removed, in words: files, module cache entries or directories.
    pub fn entries(&self) -> &'static str {
        match (self.layout, self.removed == 1) {
            (Layout::Files, true) => "file",
            (Layout::Files, false) => "files",
            (Layout::Modules, true) => "entry",
            (Layout::Modules, false) => "entries",
            (Layout::Directories, true) => "directory",
            (Layout::Directories, false) => "directories",
        }
    }

    pub fn to_json(&self) -> Value {
        json!({"id": self.id, "title": self.title, "path": self.path, "budget": self.budget,
            "before": self.before, "after": self.after, "removed": self.removed, "busy": self.busy})
    }
}

/// Trims every cache under `base` that is over its budget, for a sweep between
/// revisions. Never fails: a cache that can't be measured or trimmed now is
/// trimmed another time. Must not be called while this thread holds a [`Lease`].
pub fn maintain(base: &Path) {
    for kind in KINDS {
        if let Ok((budget, _)) = kind.budget()
            && kind.path(base).is_dir()
            && size(kind, &kind.path(base)) > budget
        {
            let _ = trim(kind, base, budget, false);
        }
    }
}

/// Trims every cache under `base` to its budget, for `projections cache prune`.
pub fn prune(base: &Path) -> Result<Vec<Trimmed>> {
    KINDS
        .iter()
        .map(|kind| {
            let (budget, _) = kind.budget()?;
            trim(kind, base, budget, true)
        })
        .collect()
}

/// Removes the cache's least recently used entries until it holds at most three
/// quarters of `budget`, once no extraction in this process is running. Another thread
/// already trimming makes this one return at once, unless `wait`.
fn trim(kind: &Kind, base: &Path, budget: u64, wait: bool) -> Result<Trimmed> {
    let path = kind.path(base);
    let mut trimmed = Trimmed {
        id: kind.id,
        title: kind.title,
        path: path.clone(),
        budget,
        before: 0,
        after: 0,
        removed: 0,
        busy: false,
        layout: kind.layout,
    };
    if !path.is_dir() {
        return Ok(trimmed);
    }
    let _turn = {
        let mut gate = GATE.lock().expect("toolchain cache gate");
        if gate.trimming && !wait {
            return Ok(trimmed);
        }
        while gate.trimming {
            gate = CHANGED.wait(gate).expect("toolchain cache gate");
        }
        gate.trimming = true;
        let turn = Turn;
        while gate.running > 0 {
            gate = CHANGED.wait(gate).expect("toolchain cache gate");
        }
        turn
    };
    let Ok(_lock) = crate::file_lock::Held::try_exclusive(prepare(kind, base)?) else {
        trimmed.before = size(kind, &path);
        trimmed.after = trimmed.before;
        trimmed.busy = true;
        return Ok(trimmed);
    };
    let mut entries = entries(kind, &path);
    trimmed.before = entries.iter().map(|entry| entry.bytes).sum();
    trimmed.after = trimmed.before;
    if trimmed.before <= budget {
        return Ok(trimmed);
    }
    let target = budget / TRIM_TO.1 * TRIM_TO.0;
    entries.sort_by(|a, b| a.used.cmp(&b.used).then_with(|| a.paths.cmp(&b.paths)));
    let mut failure = None;
    for entry in entries {
        if trimmed.after <= target {
            break;
        }
        match remove(kind, &path, &entry) {
            Ok(()) => {
                trimmed.after -= entry.bytes;
                trimmed.removed += 1;
            }
            Err(error) => {
                failure.get_or_insert((entry.paths[0].clone(), error));
            }
        }
    }
    // A cache left over its budget because files couldn't be removed says why.
    if let Some((file, error)) = failure.filter(|_| trimmed.after > budget) {
        bail!(
            "The {} is {} bytes, over its budget of {budget}, because {} can't be removed: {error}",
            kind.title,
            trimmed.after,
            file.display()
        );
    }
    Ok(trimmed)
}

/// This thread's turn to trim, ended when dropped (however trimming ends).
struct Turn;

impl Drop for Turn {
    fn drop(&mut self) {
        let mut gate = GATE.lock().expect("toolchain cache gate");
        gate.trimming = false;
        CHANGED.notify_all();
    }
}

/// The size in bytes of the entries a trim of the `kind` cache at `path` may remove, links never followed.
pub fn size(kind: &Kind, path: &Path) -> u64 {
    entries(kind, path).iter().map(|entry| entry.bytes).sum()
}

/// The doctor's items: each cache's size, budget and where it is. A cache that
/// doesn't exist yet is reported only when a definition runs a `toolchain` and every
/// extraction shares it (Go's); the others, once an extractor has used them.
pub fn doctor_items(base: Result<PathBuf>, toolchain: bool) -> Vec<Value> {
    KINDS
        .iter()
        .filter(|kind| (toolchain && kind.sharing == Sharing::All) || base.as_ref().is_ok_and(|base| kind.path(base).is_dir()))
        .map(|kind| match (&base, kind.budget()) {
            (_, Err(error)) => doctor_item("fail", kind.title, format!("{error:#}")),
            (Err(error), _) => doctor_item("warn", kind.title, format!("{error:#}")),
            (Ok(base), Ok(budget)) => budget_item(kind, &kind.path(base), budget),
        })
        .collect()
}

fn doctor_item(status: &str, title: &str, message: String) -> Value {
    json!({"status": status, "title": title, "message": message})
}

/// The cache at `path` against its `budget` and where that comes from.
fn budget_item(kind: &Kind, path: &Path, (budget, source): (u64, &str)) -> Value {
    let size = size(kind, path);
    let gib = crate::workspaces::gib;
    let budgeted = format!(
        "{} of its {} budget, {}, at {}",
        gib(size),
        gib(budget),
        kind.budget_source(source),
        path.display()
    );
    if size > budget {
        doctor_item(
            "warn",
            kind.title,
            format!("{budgeted}; over it until the next sweep trims it, or run projections cache prune"),
        )
    } else {
        doctor_item("pass", kind.title, budgeted)
    }
}

#[cfg(test)]
mod tests;
