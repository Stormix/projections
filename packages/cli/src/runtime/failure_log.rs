//! A failed extraction's whole error, outside CI: a file of the CLI's own in the per-user cache's `logs/`, which the
//! failure names as where the whole error is (`.decisions/0034`). In CI, the run's log holds it.

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::SystemTime,
};

use serde_json::Value;

use super::constants::{
    CI, GITHUB_ACTIONS, HOME_VARIABLES, KEPT_LOGS, LOG_NAME_ATTEMPTS, LOG_RETENTION, LOGS_DIRECTORY, NOT_CI, NOTHING_ON_STDERR,
};

/// Whether the CLI runs in CI, as `variable` says: in a GitHub Actions job ([`GITHUB_ACTIONS`], or the variables the
/// run's log is linked with, [`super::shared::run_log`]), or with [`CI`] set to anything but a value that says it isn't.
pub(super) fn in_ci(variable: impl Fn(&str) -> Option<String>) -> bool {
    let actions = variable(GITHUB_ACTIONS).is_some_and(|value| value == "true");
    let ci = variable(CI).is_some_and(|value| !NOT_CI.contains(&value.trim().to_ascii_lowercase().as_str()));
    actions || ci || super::shared::run_log(&variable).is_some()
}

/// The cache's directory of logs under `base`, private to its owner, with old logs removed ([`prune`]); `None` when it
/// can't be made.
pub(super) fn logs(base: &Path) -> Option<PathBuf> {
    let directory = base.join(LOGS_DIRECTORY);
    crate::cache::private_directory(&directory).ok()?;
    prune(&directory, SystemTime::now());
    Some(directory)
}

/// Removes the logs in `directory` older than [`LOG_RETENTION`] at `now`, and all but the latest [`KEPT_LOGS`] less one,
/// for the log about to be made.
fn prune(directory: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    let mut logs: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|extension| extension == "log"))
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    logs.sort();
    let excess = logs.len().saturating_sub(KEPT_LOGS - 1);
    for (index, (modified, path)) in logs.iter().enumerate() {
        let expired = now.duration_since(*modified).is_ok_and(|age| age > LOG_RETENTION);
        if index < excess || expired {
            let _ = fs::remove_file(path);
        }
    }
}

/// `error`, a failed run of `definition`'s extractor (`argv`), with its whole error written to a new log under `base`
/// ([`create`], [`record`]), which its failure then names. As it is in CI, whose run's log holds the whole error, when
/// it is no extractor's failure, or when the cache can't hold the log: the failure then names the run's log.
pub(super) fn recorded(base: Option<PathBuf>, definition: &Value, argv: &[String], error: anyhow::Error) -> anyhow::Error {
    if error.downcast_ref::<super::ProcessFailure>().is_none() {
        return error;
    }
    match create(base, definition, &extractor_name(definition, argv)) {
        Some(log) => record(&log, definition["id"].as_str().unwrap_or_default(), error),
        None => error,
    }
}

/// A new, empty file for the whole error of an extraction of `definition` by `extractor` (a built-in's ID, or a custom
/// extractor's program), in the logs under `base` ([`logs`]): named by when it ran, the projection and the extractor
/// (`2026-12-20T10-49-59Z-api-typescript-public-api.log`), readable and writable only by its owner. `None` in CI, or
/// when the cache can't hold it.
fn create(base: Option<PathBuf>, definition: &Value, extractor: &str) -> Option<PathBuf> {
    if in_ci(|name| std::env::var(name).ok()) {
        return None;
    }
    let base = base?;
    // A unit test's runner never writes to the user's own cache.
    #[cfg(test)]
    if !temporary(&base) {
        return None;
    }
    create_in(&logs(&base)?, &super::utc_now(), definition, extractor)
}

/// Whether `base` is under the temporary directory, as a test's cache is.
#[cfg(test)]
fn temporary(base: &Path) -> bool {
    let temp = std::env::temp_dir();
    let canonical = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    base.starts_with(&temp) || canonical(base).starts_with(canonical(&temp))
}

/// What names `definition`'s extractor in the file of a failure's whole error: a built-in's ID, else the file name of
/// the program its command runs (`argv`'s first, `node` or `python3`), never the path it runs from.
fn extractor_name(definition: &Value, argv: &[String]) -> String {
    if let Some(builtin) = definition["extractor"].as_str() {
        return builtin.to_owned();
    }
    argv.first()
        .and_then(|program| Path::new(program).file_name())
        .map_or_else(|| "extractor".to_owned(), |name| name.to_string_lossy().into_owned())
}

/// [`create`] in the logs directory `directory`, for an extraction that started at `started` ([`super::utc_now`]).
fn create_in(directory: &Path, started: &str, definition: &Value, extractor: &str) -> Option<PathBuf> {
    let started = started.replace(':', "-");
    let id = named(definition["id"].as_str().unwrap_or("extraction"));
    let stem = format!("{started}-{id}-{}", named(extractor));
    (1..=LOG_NAME_ATTEMPTS).find_map(|attempt| {
        let path = match attempt {
            1 => directory.join(format!("{stem}.log")),
            _ => directory.join(format!("{stem}-{attempt}.log")),
        };
        private_file(&path).ok().map(|_| path)
    })
}

/// `text` as part of a file name: its letters, digits, `-` and `.`, with `_` for anything else.
fn named(text: &str) -> String {
    text.chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '.') {
                character
            } else {
                '_'
            }
        })
        .collect()
}

/// A new file at `path`, never one that is there, readable and writable only by its owner.
fn private_file(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// `error` with its failed extractor's whole error written to `log`, made by [`create`], which its failure then names:
/// how the run's log says the failure ([`super::detail`]), then all the extractor wrote to stderr as the runner kept it,
/// with the credentials of its URLs removed, as the run's log has them. When the error is no extractor's failure, `log`
/// is removed; when it can't be written, too, and the failure names the run's log, as it does without a file.
fn record(log: &Path, id: &str, mut error: anyhow::Error) -> anyhow::Error {
    let text = match error.downcast_ref::<super::ProcessFailure>() {
        Some(failure) => logged(id, &error, failure),
        None => {
            discard(log);
            return error;
        }
    };
    let written = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(log)
        .and_then(|mut file| file.write_all(text.as_bytes()));
    match (written, error.downcast_mut::<super::ProcessFailure>()) {
        (Ok(()), Some(failure)) => failure.log = Some(log.to_path_buf()),
        _ => discard(log),
    }
    error
}

/// What [`record`] writes of `error`, `failure`'s, an extraction of `id`.
fn logged(id: &str, error: &anyhow::Error, failure: &super::ProcessFailure) -> String {
    let stderr = projections_extractor_sdk::redaction::without_credentials(&failure.stderr()).into_owned();
    let stderr = if stderr.trim().is_empty() {
        NOTHING_ON_STDERR.to_owned()
    } else {
        stderr
    };
    let printed = failure.printed();
    let printed = if printed.trim().is_empty() {
        String::new()
    } else {
        format!("\n\nIt wrote to stdout, beside the result it published:\n{}", printed.trim_end())
    };
    format!(
        "projections: {id} failed: {}\n\n{}{printed}\n",
        super::detail(error),
        stderr.trim_end()
    )
}

/// Removes the file of the whole error of the failed extractor in `error`, when it has one: for a failure that is never
/// shown.
pub(super) fn forget(error: &anyhow::Error) {
    if let Some(log) = error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .find_map(|failure| failure.log.as_deref())
    {
        discard(log);
    }
}

/// Removes `log`, made by [`create`].
fn discard(log: &Path) {
    let _ = fs::remove_file(log);
}

/// `path` as a failure names it: from `~` under the home directory (`~/Library/Caches/projections/logs/….log`), else
/// whole.
pub(super) fn shown(path: &Path) -> String {
    shown_from(path, home().as_deref())
}

/// [`shown`], with `home` the home directory.
fn shown_from(path: &Path, home: Option<&Path>) -> String {
    match home.and_then(|home| path.strip_prefix(home).ok()) {
        Some(rest) => format!("~{}{}", std::path::MAIN_SEPARATOR, rest.display()),
        None => path.display().to_string(),
    }
}

/// The home directory: the first of [`HOME_VARIABLES`] set to an absolute path.
fn home() -> Option<PathBuf> {
    HOME_VARIABLES
        .iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .find(|path| path.is_absolute())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    fn variables<'a>(set: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |name| set.iter().find(|(key, _)| *key == name).map(|(_, value)| (*value).to_owned())
    }

    #[test]
    fn ci_is_told_by_its_variables() {
        assert!(!super::in_ci(variables(&[])));
        assert!(super::in_ci(variables(&[("GITHUB_ACTIONS", "true")])));
        assert!(super::in_ci(variables(&[("CI", "true")])));
        assert!(super::in_ci(variables(&[("CI", "1")])));
        for not in ["", "0", "false", "FALSE"] {
            assert!(!super::in_ci(variables(&[("CI", not)])), "{not}");
        }
        let linked = [
            ("GITHUB_SERVER_URL", "https://github.com"),
            ("GITHUB_REPOSITORY", "example/shop"),
            ("GITHUB_RUN_ID", "4242"),
        ];
        assert!(super::in_ci(variables(&linked)));
    }

    #[test]
    fn a_failed_extraction_s_whole_error_is_a_private_file_named_by_when_what_and_by_what() {
        let base = tempfile::tempdir().unwrap();
        let directory = super::logs(base.path()).unwrap();
        let definition = json!({"id": "api/v1"});
        // One reading of the clock for both logs, so they start in the same second however long the first takes.
        let started = super::super::utc_now();
        let log = super::create_in(&directory, &started, &definition, "typescript-public-api").unwrap();
        let name = log.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.ends_with("Z-api_v1-typescript-public-api.log"), "{name}");
        assert!(name.starts_with("20") && !name.contains(':'), "{name}");
        // Another in the same second is a file of its own.
        let again = super::create_in(&directory, &started, &definition, "typescript-public-api").unwrap();
        assert_ne!(again, log);
        assert!(again.to_string_lossy().ends_with("-2.log"), "{}", again.display());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&log).unwrap().permissions().mode() & 0o777, 0o600);
            assert_eq!(std::fs::metadata(&directory).unwrap().permissions().mode() & 0o777, 0o700);
        }
        // The whole stderr, without the credentials of its URLs, after how the run's log says the failure.
        let marker = "pj-canary-failure-log";
        let lines: String = (0..60).map(|line| format!("line {line}\n")).collect();
        let failure = super::super::ProcessFailure::exited(
            "projections exited with 1",
            &format!("{lines}from https://user:{marker}@db.example.test/x\n"),
            false,
        );
        let error = super::record(&log, "api/v1", anyhow::Error::from(failure));
        let written = std::fs::read_to_string(&log).unwrap();
        assert!(written.starts_with("projections: api/v1 failed: "), "{written}");
        assert!(written.contains("line 0\n") && written.contains("line 59\n"), "{written}");
        assert!(
            written.contains("from https://db.example.test/x") && !written.contains(marker),
            "{written}"
        );
        let failure = error.downcast_ref::<super::super::ProcessFailure>().unwrap();
        assert_eq!(failure.log.as_deref(), Some(log.as_path()));
        // The CLI's own report names it too, and still says how to run the extractor yourself.
        let report = crate::diagnostics::report(&error);
        let pointer = format!(". The whole error is in {}", super::shown(&log));
        assert!(report["message"].as_str().unwrap().ends_with(&pointer), "{report}");
        assert!(report["hint"].as_str().unwrap().contains("Run it yourself"), "{report}");
        // An extractor that wrote nothing to stderr has a log that says so.
        let quiet = super::record(
            &again,
            "api/v1",
            anyhow::Error::from(super::super::ProcessFailure::exited("projections exited with 1", "", false)),
        );
        assert!(
            std::fs::read_to_string(&again)
                .unwrap()
                .ends_with("\n\nThe extractor wrote nothing to stderr.\n")
        );
        assert!(quiet.downcast_ref::<super::super::ProcessFailure>().unwrap().log.is_some());
        // What it printed beside a result it published follows stderr, its credentials removed, in both logs.
        let mut printing = super::super::ProcessFailure::exited("projections exited with 1", "an error\n", false);
        printing.printed = format!("Loading https://user:{marker}@db.example.test/x\n").into_bytes();
        let error = super::record(&again, "api/v1", anyhow::Error::from(printing));
        let written = std::fs::read_to_string(&again).unwrap();
        assert!(
            written.ends_with("an error\n\nIt wrote to stdout, beside the result it published:\nLoading https://db.example.test/x\n"),
            "{written}"
        );
        let logged = crate::runtime::logged(&error);
        assert!(
            logged.ends_with("\n  an error\n  [stdout]\n  Loading https://db.example.test/x"),
            "{logged}"
        );
    }

    #[test]
    fn a_log_that_can_t_be_written_leaves_the_failure_naming_the_run_s_log() {
        let base = tempfile::tempdir().unwrap();
        let missing = base.path().join("gone").join("x.log");
        let failure = super::super::ProcessFailure::exited("projections exited with 1", "boom\n", false);
        let error = super::record(&missing, "api", anyhow::Error::from(failure));
        let failure = error.downcast_ref::<super::super::ProcessFailure>().unwrap();
        assert_eq!(failure.log, None);
        assert_eq!(
            super::super::shared::shared_reason_in(failure, None),
            "projections exited with 1. It didn't report why. An extractor that reports its failure with a summary (an SDK's `fail`) is named here by it. The whole error is in the run's log."
        );
        // A failure that isn't an extractor's has no log, and one made for it is removed.
        assert!(
            super::recorded(
                Some(base.path().to_path_buf()),
                &json!({"id": "api"}),
                &[],
                anyhow::anyhow!("not a process")
            )
            .to_string()
                == "not a process"
        );
        let directory = super::logs(base.path()).unwrap();
        let log = super::create_in(&directory, &super::super::utc_now(), &json!({"id": "api"}), "node").unwrap();
        let _ = super::record(&log, "api", anyhow::anyhow!("not a process"));
        assert!(!log.exists());
    }

    #[test]
    fn a_unit_test_s_runner_never_writes_a_log_to_the_user_s_own_cache() {
        let failed = || anyhow::Error::from(super::super::ProcessFailure::exited("projections exited with 1", "boom\n", false));
        let definition = json!({"id": "api"});
        // A runner without a cache of its own uses the user's, which gets no log.
        if let Ok(user) = super::super::Runner::new(std::env::temp_dir(), false).cache_base()
            && !super::temporary(&user)
        {
            let error = super::recorded(Some(user), &definition, &[], failed());
            assert_eq!(error.downcast_ref::<super::super::ProcessFailure>().unwrap().log, None);
        }
        let base = tempfile::tempdir().unwrap();
        let error = super::recorded(Some(base.path().to_path_buf()), &definition, &[], failed());
        let in_ci = super::in_ci(|name| std::env::var(name).ok());
        assert_eq!(error.downcast_ref::<super::super::ProcessFailure>().unwrap().log.is_some(), !in_ci);
    }

    #[test]
    fn the_logs_keep_the_latest_and_none_past_their_retention() {
        let base = tempfile::tempdir().unwrap();
        let directory = base.path().join("logs");
        std::fs::create_dir(&directory).unwrap();
        let now = std::time::SystemTime::now();
        let made = |name: &str, age: std::time::Duration| {
            let path = directory.join(name);
            let file = std::fs::File::create(&path).unwrap();
            file.set_modified(now - age).unwrap();
            path
        };
        let hour = std::time::Duration::from_secs(3600);
        let recent: Vec<_> = (0..super::KEPT_LOGS + 3)
            .map(|index| made(&format!("recent-{index:02}.log"), hour * (index as u32 + 1)))
            .collect();
        let old = made("old.log", super::LOG_RETENTION + hour);
        let other = made("notes.txt", super::LOG_RETENTION + hour);
        super::prune(&directory, now);
        assert!(!old.exists() && other.exists());
        // The latest, less one for the log about to be made.
        let kept: Vec<_> = recent.iter().filter(|path| path.exists()).collect();
        assert_eq!(kept.len(), super::KEPT_LOGS - 1);
        assert!(recent[0].exists() && !recent[super::KEPT_LOGS - 1].exists());
    }

    #[test]
    fn a_log_under_the_home_directory_is_named_from_tilde() {
        let home = std::env::temp_dir().join("home");
        let log = ["Library", "Caches", "projections", "logs", "x.log"]
            .iter()
            .fold(home.clone(), |path, part| path.join(part));
        let separator = std::path::MAIN_SEPARATOR;
        assert_eq!(
            super::shown_from(&log, Some(&home)),
            format!("~{separator}Library{separator}Caches{separator}projections{separator}logs{separator}x.log")
        );
        let elsewhere = std::env::temp_dir().join("elsewhere.log");
        assert_eq!(super::shown_from(&elsewhere, Some(&home)), elsewhere.display().to_string());
        assert_eq!(super::shown_from(&log, None), log.display().to_string());
    }
}
