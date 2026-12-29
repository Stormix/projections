//! Whether NuGet works in the environment a .NET extractor runs `dotnet` with. NuGet reads where the machine keeps
//! programs and the user's settings from the environment, and fails every restore without them: on Windows,
//! `ProgramFiles` and `APPDATA`. `dotnet --list-sdks` never reaches NuGet, so the SDK check can't tell.

use super::{BUILTINS, built, executable};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

/// The SDK's first-run changes to the machine, turned off as .NET extraction turns them off (`FIRST_RUN` in
/// dotnet-support's toolchain, which the CLI doesn't depend on): a private CLI home would make them on every probe.
const FIRST_RUN: [(&str, &str); 3] = [
    ("DOTNET_ADD_GLOBAL_TOOLS_TO_PATH", "false"),
    ("DOTNET_GENERATE_ASPNET_CERTIFICATE", "false"),
    ("DOTNET_SKIP_WORKLOAD_INTEGRITY_CHECK", "true"),
];

/// How long NuGet may take to list its folders before doctor stops asking. Doctor asks twice: `dotnet`'s first run on a
/// machine reads the SDK from a cold disk, which on a busy CI runner has taken from 2 s to more than 30 s, and the run
/// after it answers in a fraction of a second.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

/// What the probe found: NuGet works, fails with what it said, or didn't answer within [`PROBE_TIMEOUT`].
#[derive(Clone, Debug, PartialEq)]
enum Probed {
    Works,
    Fails(String),
    Unanswered,
}

/// The most of each of the probe's output streams doctor keeps: what it says first is why it failed.
const PROBE_OUTPUT: u64 = 64 * 1024;

/// How often doctor checks whether the probe has finished.
const PROBE_POLL: Duration = Duration::from_millis(10);

/// Doctor's status and message for NuGet in the environment the .NET built-in `definition` runs `dotnet` with: a
/// failure saying why it fails, or a warning when `dotnet` didn't answer either time doctor asked. `None` when it
/// works, when the extractor restores nothing, or when doctor doesn't ask (it would run the checkout's own `dotnet`).
pub(crate) fn need(root: &Path, definition: &Value) -> Option<(&'static str, String)> {
    let id = definition["extractor"].as_str()?;
    if !BUILTINS.contains(&id) || !crate::extractors::requires_trust(definition) {
        return None;
    }
    // Whatever it builds or restores, even none named: `nuget-dependencies` without `inputs.projects` restores every
    // project it finds. A composition read from `inputs.assembly` runs only the prebuilt helper, and no NuGet.
    built(id, &definition["inputs"])?;
    let dotnet = executable(root, &definition["inputs"])?.ok()?;
    // Doctor never runs a batch file ([`crate::runtime::runs_as_batch`]), so it can't check one.
    if crate::runtime::runs_as_batch(&dotnet.to_string_lossy()) {
        return None;
    }
    let granted: Vec<String> = definition["execution"]["environment"]
        .as_array()
        .map(|names| names.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    let granted = locating(granted);
    let said = remembered(&dotnet, granted, |granted| {
        let scratch = tempfile::tempdir().ok()?;
        // A temporary directory inside the checkout would put its global.json, which can select an SDK the checkout
        // provides, over the probe: doctor runs no repository code, so it doesn't ask.
        if outside(scratch.path(), root) != Some(true) {
            return None;
        }
        let base = crate::runtime::Runner::new(root.to_owned(), false).environment(granted).ok()?;
        let mut environment = extraction_environment(base, scratch.path(), cfg!(windows));
        // What it runs by a bare name is never found in the checkout or a relative directory.
        let searched = crate::runtime::probe_path(&environment, &[root]);
        environment.extend(searched);
        answered(&dotnet, scratch.path(), &environment, PROBE_TIMEOUT)
    })?;
    let said = match said {
        Probed::Works => return None,
        Probed::Unanswered => {
            return Some((
                "warn",
                format!(
                    "{} didn't list NuGet's folders within {} s, twice, so doctor couldn't check that NuGet works in the environment .NET extraction gives it: run doctor again",
                    dotnet.display(),
                    PROBE_TIMEOUT.as_secs()
                ),
            ));
        }
        Probed::Fails(said) => said,
    };
    let first = said
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("it exited with an error");
    Some((
        "fail",
        format!(
            "{} can't run NuGet in the environment .NET extraction gives it, so every restore fails: {first}",
            dotnet.display()
        ),
    ))
}

/// The granted variables that say where .NET and NuGet keep their files, which the probe passes on, in any case as
/// Windows reads names. Doctor runs without trust, and a grant is not an execution grant: a granted variable that makes
/// `dotnet` load code, such as `DOTNET_STARTUP_HOOKS`, could run the checkout's, so no other grant reaches the probe.
const LOCATING: [&str; 12] = [
    "DOTNET_ROOT",
    "DOTNET_CLI_HOME",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_DATA_HOME",
    "NUGET_PACKAGES",
    "NUGET_SCRATCH",
    "NUGET_HTTP_CACHE_PATH",
    "NUGET_PLUGINS_CACHE_PATH",
    "NUGET_COMMON_APPLICATION_DATA",
];

/// Those of `granted` in [`LOCATING`].
fn locating(granted: Vec<String>) -> Vec<String> {
    granted
        .into_iter()
        .filter(|name| LOCATING.iter().any(|locating| locating.eq_ignore_ascii_case(name)))
        .collect()
}

/// Whether `directory` is outside `checkout`, both as the file system resolves them; `None` when either can't be.
fn outside(directory: &Path, checkout: &Path) -> Option<bool> {
    Some(!directory.canonicalize().ok()?.starts_with(checkout.canonicalize().ok()?))
}

/// What `run` found for `dotnet` with the variables in `granted`, remembered for the life of the process: doctor asks
/// once per `dotnet` and grant, however many projections share them.
fn remembered(dotnet: &Path, mut granted: Vec<String>, run: impl FnOnce(&[String]) -> Option<Probed>) -> Option<Probed> {
    type Found = Mutex<HashMap<(PathBuf, Vec<String>), Option<Probed>>>;
    static FOUND: OnceLock<Found> = OnceLock::new();
    granted.sort();
    let key = (dotnet.to_owned(), granted);
    if let Some(found) = FOUND.get_or_init(Found::default).lock().expect("NuGet lock").get(&key) {
        return found.clone();
    }
    let found = run(&key.1);
    FOUND
        .get_or_init(Found::default)
        .lock()
        .expect("NuGet lock")
        .insert(key, found.clone());
    found
}

/// The environment .NET extraction runs `dotnet` with, from the runner's `base`: a private CLI home in `scratch`
/// unless granted, the SDK's first-run changes to the machine turned off, and on Windows the runner's stand-ins for the
/// user's data folders.
fn extraction_environment(mut environment: BTreeMap<String, String>, scratch: &Path, windows: bool) -> BTreeMap<String, String> {
    if windows {
        crate::runtime::stand_in_for_user_folders(scratch, &mut environment);
    }
    environment
        .entry("DOTNET_CLI_HOME".into())
        .or_insert_with(|| scratch.join("home").to_string_lossy().into_owned());
    for (name, value) in [("DOTNET_CLI_TELEMETRY_OPTOUT", "1"), ("DOTNET_NOLOGO", "1")]
        .into_iter()
        .chain(FIRST_RUN)
    {
        // And every spelling of it the definition grants: Windows' environment ignores case, so a granted
        // `dotnet_add_global_tools_to_path` would otherwise reach dotnet in its place.
        let spellings: Vec<String> = environment.keys().filter(|key| key.eq_ignore_ascii_case(name)).cloned().collect();
        for key in std::iter::once(name.to_owned()).chain(spellings) {
            environment.insert(key, value.into());
        }
    }
    environment
}

/// [`probe`], and once more when `dotnet` didn't answer: the first run has read the SDK from disk.
fn answered(dotnet: &Path, directory: &Path, environment: &BTreeMap<String, String>, timeout: Duration) -> Option<Probed> {
    match probe(dotnet, directory, environment, timeout)? {
        Probed::Unanswered => probe(dotnet, directory, environment, timeout),
        probed => Some(probed),
    }
}

/// Runs `dotnet nuget locals global-packages --list` in `directory`, away from any checkout so no `global.json` or
/// `nuget.config` of its own is in the way, for at most `timeout`: unanswered when it, or its output, didn't end within
/// `timeout`, and `None` when it couldn't start.
fn probe(dotnet: &Path, directory: &Path, environment: &BTreeMap<String, String>, timeout: Duration) -> Option<Probed> {
    let mut child = Command::new(dotnet)
        .args(["nuget", "locals", "global-packages", "--list"])
        .current_dir(directory)
        .env_clear()
        .envs(environment)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    // Read while it runs: a full pipe would stop it before it exits.
    let stderr = drain(child.stderr.take()?);
    let stdout = drain(child.stdout.take()?);
    let start = Instant::now();
    let deadline = start + timeout;
    let status = loop {
        let waited = child.try_wait();
        if let Ok(Some(status)) = waited {
            break status;
        }
        if waited.is_ok() && start.elapsed() < timeout {
            std::thread::sleep(PROBE_POLL);
            continue;
        }
        let _ = child.kill();
        let _ = child.wait();
        return waited.is_ok().then_some(Probed::Unanswered);
    };
    // Within the same deadline: a process `dotnet` started may still hold its output open after it exits, which is as
    // unanswered as a `dotnet` that hasn't exited.
    let mut said = String::new();
    for output in [stderr, stdout] {
        match output.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(text) => said.push_str(&text),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => return Some(Probed::Unanswered),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return None,
        }
    }
    if status.success() {
        return Some(Probed::Works);
    }
    Some(Probed::Fails(said))
}

/// Reads `pipe` to its end on a thread of its own, keeping its first [`PROBE_OUTPUT`] bytes, and sends them once it
/// ends. A pipe a lingering process holds open never ends: its reader is left behind, and the probe counts it unanswered.
fn drain(mut pipe: impl Read + Send + 'static) -> std::sync::mpsc::Receiver<String> {
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let _ = (&mut pipe).take(PROBE_OUTPUT).read_to_end(&mut kept);
        let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        let _ = send.send(String::from_utf8_lossy(&kept).into_owned());
    });
    receive
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_probe_runs_with_the_environment_extraction_gives_dotnet() {
        let scratch = tempfile::tempdir().unwrap();
        let base = BTreeMap::from([("PATH".to_owned(), "/bin".to_owned())]);
        let environment = extraction_environment(base.clone(), scratch.path(), true);
        for (name, folder) in crate::runtime::WINDOWS_USER_FOLDERS {
            assert_eq!(environment[name], scratch.path().join(folder).to_string_lossy(), "{name}");
        }
        assert_eq!(environment["DOTNET_CLI_HOME"], scratch.path().join("home").to_string_lossy());
        for (name, value) in FIRST_RUN {
            assert_eq!(environment[name], value, "{name}");
        }
        // Only grants that locate .NET's and NuGet's files reach the probe, never one that loads code.
        let granted = ["DOTNET_STARTUP_HOOKS", "NuGet_Packages", "DOTNET_ROOT", "DOTNET_ADDITIONAL_DEPS"].map(String::from);
        assert_eq!(locating(granted.to_vec()), ["NuGet_Packages", "DOTNET_ROOT"]);
        // A scratch directory inside the checkout is no place to probe from.
        let checkout = tempfile::tempdir().unwrap();
        let inside = checkout.path().join(".tmp");
        std::fs::create_dir(&inside).unwrap();
        assert_eq!(outside(&inside, checkout.path()), Some(false));
        assert_eq!(outside(scratch.path(), checkout.path()), Some(true));
        // A granted spelling of a first-run switch in another case is turned off too.
        let cased = BTreeMap::from([("dotnet_add_global_tools_to_path".to_owned(), "true".to_owned())]);
        let cased = extraction_environment(cased, scratch.path(), false);
        assert_eq!(cased["dotnet_add_global_tools_to_path"], "false");
        assert_eq!(cased["DOTNET_ADD_GLOBAL_TOOLS_TO_PATH"], "false");
        // Off Windows there are no stand-ins, and a granted CLI home is kept.
        let mut granted = base;
        granted.insert("DOTNET_CLI_HOME".into(), "/cli".into());
        let elsewhere = extraction_environment(granted, scratch.path(), false);
        assert!(!elsewhere.contains_key("APPDATA"));
        assert_eq!(elsewhere["DOTNET_CLI_HOME"], "/cli");
    }

    /// Where `dotnet` is installed, NuGet works in the environment extraction gives it, on every operating system:
    /// on Windows only with the machine's locations and the user folders' stand-ins.
    #[test]
    fn nuget_works_in_the_extraction_environment() {
        let Some(dotnet) = crate::runtime::which("dotnet") else { return };
        let scratch = tempfile::tempdir().unwrap();
        let base = crate::runtime::Runner::new(scratch.path().to_owned(), false)
            .environment(&[])
            .unwrap();
        let environment = extraction_environment(base, scratch.path(), cfg!(windows));
        assert_eq!(answered(&dotnet, scratch.path(), &environment, PROBE_TIMEOUT), Some(Probed::Works));
    }

    /// A `dotnet` that answers only after its first run, as one whose first run reads the SDK from a cold disk does, is
    /// asked again; one that never answers is unanswered both times.
    #[cfg(unix)]
    #[test]
    fn a_probe_that_doesnt_answer_is_asked_once_more() {
        use std::os::unix::fs::PermissionsExt;
        let scratch = tempfile::tempdir().unwrap();
        let fake = |name: &str, script: &str| {
            let path = scratch.path().join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        let warmed = scratch.path().join("warmed");
        let cold = fake(
            "cold",
            &format!("[ -e '{0}' ] && exit 0; : > '{0}'; exec sleep 5", warmed.display()),
        );
        let stuck = fake("stuck", "exec sleep 5");
        // It exits, but what it started keeps its output open.
        let lingering = fake("lingering", "sleep 5 & exit 0");
        let environment = BTreeMap::from([("PATH".to_owned(), "/bin:/usr/bin".to_owned())]);
        let timeout = Duration::from_millis(500);
        assert_eq!(probe(&stuck, scratch.path(), &environment, timeout), Some(Probed::Unanswered));
        assert_eq!(probe(&lingering, scratch.path(), &environment, timeout), Some(Probed::Unanswered));
        assert_eq!(answered(&cold, scratch.path(), &environment, timeout), Some(Probed::Works));
        assert_eq!(answered(&stuck, scratch.path(), &environment, timeout), Some(Probed::Unanswered));
    }
}
