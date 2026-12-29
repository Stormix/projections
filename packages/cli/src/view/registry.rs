//! The per-project record of a running viewer, so `projections view …`
//! subcommands and `projections mcp` find it: its URL (with the token), the key
//! its control endpoints need, its process and whether it runs repository code. It lives in the per-user
//! cache, owner-only, never in the repository. A record outlives a viewer that
//! was killed or a machine that restarted: [`live`] checks its process and its
//! URL before anything trusts it, and removes it when either is gone.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// A running viewer, as its record says.
#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    /// The page's URL, `http://127.0.0.1:PORT/TOKEN/`.
    pub url: String,
    /// The key its control endpoints need (see [`super::CONTROL_KEY_SCHEME`]); none in a record an earlier version
    /// wrote, whose viewer needs none.
    pub control: Option<String>,
    pub pid: u32,
    pub trust: bool,
    /// It holds the extractor fixed (`--hold-extractor`, [`crate::runtime::hold`]).
    pub hold_extractor: bool,
    /// It refuses every network access (`--offline`, [`crate::network::offline`]).
    pub offline: bool,
    /// Its page resolves a built-in theme's name in `?theme=` (decision 0079); a viewer an earlier version started takes
    /// only a seed's JSON there.
    pub theme_names: bool,
    /// Its `screenshot` tool takes the color mode as `colorMode` (decision 0079); a viewer an earlier version started
    /// names it `theme`.
    pub screenshot_color_mode: bool,
}

impl Record {
    /// Why this viewer can't run this process's extractions: the switch it was started with, or without, that this
    /// process differs on (`--hold-extractor`, `--offline`). Its runs take their switches from it, not from whoever
    /// asks.
    pub fn mismatch(&self) -> Option<String> {
        let said = |switch: &str, running: bool| {
            let (it, this) = if running { ("with", "without") } else { ("without", "with") };
            format!(
                "The running viewer was started {it} {switch}, and this command runs {this} it: run projections view show {this} it to restart the viewer, or this command {it} it"
            )
        };
        if self.hold_extractor != crate::runtime::hold::held() {
            return Some(said("--hold-extractor", self.hold_extractor));
        }
        (self.offline != crate::network::offline()).then(|| said("--offline", self.offline))
    }

    pub fn json(&self) -> Value {
        let mut value = json!({"format": "projections.viewer", "version": 1, "url": self.url, "pid": self.pid, "trust": self.trust});
        if let Some(control) = &self.control {
            value["control"] = json!(control);
        }
        if self.hold_extractor {
            value["holdExtractor"] = json!(true);
        }
        if self.offline {
            value["offline"] = json!(true);
        }
        if self.theme_names {
            value["themeNames"] = json!(true);
        }
        if self.screenshot_color_mode {
            value["screenshotColorMode"] = json!(true);
        }
        value
    }

    /// How a client reaches its viewer: its URL, with its control key.
    pub fn endpoint(&self) -> super::client::Endpoint<'_> {
        super::client::Endpoint {
            url: &self.url,
            control: self.control.as_deref(),
        }
    }

    /// Its port and token, so a viewer that replaces it can keep its URL.
    pub fn address(&self) -> Option<(u16, String)> {
        let rest = self.url.strip_prefix("http://127.0.0.1:")?;
        let (port, token) = rest.split_once('/')?;
        let token = token.trim_end_matches('/');
        if token.is_empty() || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        Some((port.parse().ok()?, token.to_owned()))
    }

    fn parse(value: &Value) -> Option<Self> {
        if value["format"] != "projections.viewer" || value["version"] != 1 {
            return None;
        }
        Some(Self {
            url: value["url"].as_str()?.to_owned(),
            control: value["control"].as_str().map(str::to_owned),
            pid: u32::try_from(value["pid"].as_u64()?).ok()?,
            trust: value["trust"].as_bool()?,
            hold_extractor: value["holdExtractor"].as_bool().unwrap_or(false),
            offline: value["offline"].as_bool().unwrap_or(false),
            theme_names: value["themeNames"].as_bool().unwrap_or(false),
            screenshot_color_mode: value["screenshotColorMode"].as_bool().unwrap_or(false),
        })
    }
}

/// The record's file for the project `project` (its directory relative to the repository, empty for the root) of the
/// repository at `root`, under `base`. A viewer serves one project's definitions, so each project has its own.
pub fn path_in(base: &Path, root: &Path, project: &str) -> PathBuf {
    base.join("views").join(format!("{}.json", key(root, project)))
}

/// The name a project's files have in the cache's `views` directory: a digest of its repository and directory.
pub(super) fn key(root: &Path, project: &str) -> String {
    let key = if project.is_empty() {
        root.to_string_lossy().into_owned()
    } else {
        format!("{}\n{project}", root.to_string_lossy())
    };
    let digest = Sha256::digest(key.as_bytes());
    digest[..16].iter().map(|byte| format!("{byte:02x}")).collect()
}

fn path(root: &Path) -> Result<PathBuf> {
    Ok(path_in(&crate::cache::base()?, root, crate::project::prefix()))
}

/// The record for `root`, if there is one that only this user can read: it holds the viewer's control key, and a
/// record another user could plant would point the CLI at their server.
pub fn read(root: &Path) -> Option<Record> {
    read_at(&path(root).ok()?)
}

/// The record in `file`, if only this user can read it.
fn read_at(file: &Path) -> Option<Record> {
    if !super::address::private_file(file) {
        return None;
    }
    let bytes = std::fs::read(file).ok()?;
    Record::parse(&serde_json::from_slice(&bytes).ok()?)
}

/// Runs `then` on the record's file for `root` while holding the project's record lock (`<key>.lock` beside it), so
/// that writing a record, and checking and removing one, are each a single step to every process: a viewer that stops
/// never removes the record a viewer replacing it wrote meanwhile.
fn locked<T>(root: &Path, then: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
    locked_at(&path(root)?, then)
}

/// [`locked`] for the record's file at `file`.
fn locked_at<T>(file: &Path, then: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
    let directory = file.parent().context("The viewer's record has no directory")?;
    crate::cache::private_directory(directory.parent().unwrap_or(directory))?;
    crate::cache::private_directory(directory)?;
    let mut options = std::fs::OpenOptions::new();
    options.create(true).truncate(false).write(true);
    // Owner-only, like the record: another user who could open it could hold the lock and block every viewer.
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let lock = options
        .open(file.with_extension("lock"))
        .context("Cannot lock the viewer's record")?;
    let _lock = crate::file_lock::Held::exclusive(lock).context("Cannot lock the viewer's record")?;
    then(file)
}

/// Records the viewer for `root`, replacing any earlier record.
pub fn write(root: &Path, record: &Record) -> Result<()> {
    locked(root, |file| write_private(file, &record.json())).context("Cannot record the viewer")
}

/// Writes `value` to `file` in the cache, owner-only, replacing it whole: its directories are created owner-only and
/// must be, and the file is written beside it and renamed over it.
pub(super) fn write_private(file: &Path, value: &Value) -> Result<()> {
    write_private_bytes(file, &serde_json::to_vec(value)?)
}

/// [`write_private`] for any bytes.
pub fn write_private_bytes(file: &Path, bytes: &[u8]) -> Result<()> {
    let directory = file.parent().context("The viewer's file has no directory")?;
    crate::cache::private_directory(directory.parent().unwrap_or(directory))?;
    crate::cache::private_directory(directory)?;
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let temporary = directory.join(format!(".{name}.{}.tmp", std::process::id()));
    let _ = std::fs::remove_file(&temporary);
    crate::create_file(&temporary, bytes)?;
    std::fs::rename(&temporary, file).with_context(|| format!("Cannot write {}", file.display()))
}

/// Removes the record for `root` when it is still the one of the viewer at `url` in the process `pid`, as a viewer
/// does when it stops. A viewer that replaced it in place has its URL, but not its process.
pub fn remove(root: &Path, url: &str, pid: u32) {
    let _ = locked(root, |file| {
        if read_at(file).is_some_and(|record| record.url == url && record.pid == pid) {
            std::fs::remove_file(file)?;
        }
        Ok(())
    });
}

/// What a record says of its viewer, once checked (`verdict`).
#[derive(Debug, PartialEq)]
enum Verdict {
    /// Its process is alive and answers at its URL as that process.
    Live,
    /// Its process is gone, or something else answers at its URL: the record is removed.
    Stale,
    /// An earlier version's viewer (its record has no control key), whose process is alive: it can't prove it holds
    /// its token, so nothing is sent to it, and its record is kept.
    Earlier,
}

/// Checks the viewer `record` names within `limit` (`Verdict`).
async fn verdict(record: &Record, limit: Duration) -> Verdict {
    if !process_alive(record.pid) {
        return Verdict::Stale;
    }
    if record.control.is_none() {
        return Verdict::Earlier;
    }
    if answers(record, limit).await {
        Verdict::Live
    } else {
        Verdict::Stale
    }
}

/// The viewer recorded for `root` when it is running: its process is alive, and it answers at its URL as that
/// process within `limit`. Otherwise the record is stale (its process was killed, or the machine restarted and another
/// process has its port) and is removed, so a new viewer replaces it. A viewer an earlier version started is an
/// error, with its record kept: this version can't check it, and starting another beside it would leave two.
pub async fn live(root: &Path, limit: Duration) -> Result<Option<Record>> {
    let Some(record) = read(root) else {
        return Ok(None);
    };
    match verdict(&record, limit).await {
        Verdict::Live => Ok(Some(record)),
        Verdict::Stale => {
            remove(root, &record.url, record.pid);
            Ok(None)
        }
        Verdict::Earlier => {
            let file = path(root).map_or_else(|_| "its record".to_owned(), |file| file.display().to_string());
            anyhow::bail!(
                "A viewer started by an earlier version of Projections is running for this repository (process {}). \
                 Stop it with that version's projections view stop, or end process {}, then run this again. If process {} \
                 isn't a Projections viewer, delete {file}.",
                record.pid,
                record.pid,
                record.pid
            )
        }
    }
}

/// Whether the viewer answers at its URL, as the process its record names (`names_process`). The server there first
/// proves it holds the record's token (`client::proves`), so neither the token nor the control key goes to a process
/// that took the port, whatever pid it claims.
async fn answers(record: &Record, limit: Duration) -> bool {
    let Some((_, token)) = record.address() else {
        return false;
    };
    if !super::client::proves(&record.url, &token, limit).await {
        return false;
    }
    match super::client::request(record.endpoint(), "GET", "control/state", None, limit).await {
        Ok(response) if response.status == 200 => response.json().is_ok_and(|state| names_process(&state, record.pid)),
        _ => false,
    }
}

/// Whether a viewer's state names the process `pid`: a server that doesn't say which process it is (another program,
/// or another user's server at the port a stale record names) isn't the recorded viewer.
fn names_process(state: &serde_json::Value, pid: u32) -> bool {
    state["pid"].as_u64() == Some(u64::from(pid))
}

/// Whether the process `pid` is running as this user. One running as another user (EPERM) isn't this user's viewer,
/// whatever its record says: a stale record's pid can name another user's process.
pub fn process_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(pid) = libc::pid_t::try_from(pid) else {
            return false;
        };
        // Signal 0 checks without signalling; EPERM means it runs as another user, so it isn't ours.
        pid > 0 && unsafe { libc::kill(pid, 0) } == 0
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, STILL_ACTIVE},
            System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        };
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let read = unsafe { GetExitCodeProcess(handle, &mut code) } != 0;
        unsafe { CloseHandle(handle) };
        read && code == STILL_ACTIVE as u32
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pid;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_record_s_lock_ends_with_its_change_while_a_forked_child_holds_it() {
        let base = tempfile::tempdir().unwrap();
        let file = base.path().join("views").join("project.json");
        let child = locked_at(&file, |_| Ok(crate::file_lock::ForkedChild::spawn())).unwrap();
        let free = std::fs::File::open(file.with_extension("lock")).unwrap().try_lock().is_ok();
        child.exec();
        assert!(free, "the child's copy kept the record's lock");
    }

    #[test]
    fn records_round_trip_and_reject_other_documents() {
        let record = Record {
            url: "http://127.0.0.1:1/t/".into(),
            control: Some("k".into()),
            pid: 7,
            trust: true,
            hold_extractor: false,
            offline: false,
            theme_names: true,
            screenshot_color_mode: true,
        };
        assert_eq!(Record::parse(&record.json()), Some(record.clone()));
        assert_eq!(record.json()["themeNames"], json!(true));
        assert_eq!(record.json()["screenshotColorMode"], json!(true));
        // An earlier version's record, without a control key, still names its viewer.
        let earlier = Record {
            control: None,
            theme_names: false,
            screenshot_color_mode: false,
            ..record.clone()
        };
        assert!(earlier.json().get("themeNames").is_none());
        assert!(earlier.json().get("screenshotColorMode").is_none());
        assert_eq!(Record::parse(&earlier.json()), Some(earlier));
        // One that holds the extractor fixed says so, and a record without it doesn't.
        let held = Record {
            hold_extractor: true,
            offline: true,
            ..record
        };
        assert_eq!(
            (&held.json()["holdExtractor"], &held.json()["offline"]),
            (&json!(true), &json!(true))
        );
        assert_eq!(Record::parse(&held.json()), Some(held));
        assert_eq!(Record::parse(&json!({"format": "other"})), None);
    }

    #[test]
    fn a_record_names_its_port_and_token() {
        let record = |url: &str| Record {
            url: url.into(),
            control: None,
            pid: 7,
            trust: false,
            hold_extractor: false,
            offline: false,
            theme_names: false,
            screenshot_color_mode: false,
        };
        assert_eq!(record("http://127.0.0.1:4100/ab12/").address(), Some((4100, "ab12".to_owned())));
        assert_eq!(record("http://127.0.0.1:4100/../").address(), None);
        assert_eq!(record("http://example.com:4100/ab12/").address(), None);
    }

    #[tokio::test]
    async fn an_earlier_versions_viewer_is_neither_probed_nor_taken_for_stale() {
        let limit = Duration::from_secs(1);
        let record = |control: Option<String>, pid: u32| Record {
            url: format!("http://127.0.0.1:9/{}/", "a".repeat(64)),
            control,
            pid,
            trust: false,
            hold_extractor: false,
            offline: false,
            theme_names: false,
            screenshot_color_mode: false,
        };
        // An earlier version's record has no control key: while its process runs, it is kept and nothing is sent.
        assert_eq!(verdict(&record(None, std::process::id()), limit).await, Verdict::Earlier);
        // This version's, with nothing proving it at its port, is stale; so is any whose process is gone.
        assert_eq!(
            verdict(&record(Some("0".repeat(64)), std::process::id()), limit).await,
            Verdict::Stale
        );
        assert_eq!(verdict(&record(None, u32::MAX), limit).await, Verdict::Stale);
    }

    #[test]
    fn only_running_processes_are_alive() {
        assert!(process_alive(std::process::id()));
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" })
            .args(if cfg!(windows) { &["/C", "exit"][..] } else { &[][..] })
            .spawn()
            .unwrap();
        let pid = child.id();
        child.wait().unwrap();
        assert!(!process_alive(pid), "a process that exited");
        // Another user's process (init, as anyone but root) isn't this user's viewer.
        #[cfg(unix)]
        if unsafe { libc::geteuid() } != 0 {
            assert!(!process_alive(1), "another user's process");
        }
    }

    #[test]
    fn only_a_state_naming_the_recorded_process_is_its_viewer() {
        assert!(names_process(&json!({"pid": 7}), 7));
        assert!(!names_process(&json!({"pid": 8}), 7));
        // A server that says no process (another program, or another user's at a stale record's port) isn't it.
        assert!(!names_process(&json!({}), 7));
        assert!(!names_process(&json!({"pid": "7"}), 7));
    }

    #[test]
    fn each_repository_and_project_has_its_own_record() {
        let base = Path::new("/cache");
        let a = path_in(base, Path::new("/src/a"), "");
        assert_ne!(a, path_in(base, Path::new("/src/b"), ""));
        assert_ne!(a, path_in(base, Path::new("/src/a"), "opensource"));
        assert_ne!(path_in(base, Path::new("/src/a"), "x"), path_in(base, Path::new("/src/a"), "y"));
        assert!(a.starts_with("/cache/views"));
    }
}
