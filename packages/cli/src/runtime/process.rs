//! Running processes under supervision: extractors, containers, Git and
//! prepare steps, with their output bounded and their process trees stopped.

use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex, atomic::Ordering, mpsc},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow, ensure};

use super::{ProcessOutput, Runner};
use crate::supervision::Group;
use program::found_from;

mod failure;
mod paths;
mod permitted;
pub use failure::ProcessFailure;
pub(super) use failure::SHOWN_BYTES;
pub(super) use program::has_directory;
pub(crate) use program::{
    Finding, admissible, batch_environment, is_bare, located, path_of, probe_directory, probe_path, runs_as_batch, spawned, trusted,
};
pub(super) use projections_extractor_sdk::programs::enclosing_checkout;

/// How long one Git command may run.
pub(super) const GIT_TIMEOUT_MS: u64 = 30_000;

/// How much of a process's stderr is kept in memory: its end, as a tool says
/// why it failed last. The rest goes to the run's log, when it has one.
pub(super) const STDERR_TAIL: usize = 1024 * 1024;

/// What a process may write: up to `stdout` bytes on stdout, counting on past
/// that to `drain` bytes to say how much it wrote, and stderr of any length,
/// its end kept and all of it written to `log`, if any, once it's longer.
pub(super) struct Bounds<'a> {
    pub(super) stdout: usize,
    pub(super) drain: usize,
    pub(super) log: Option<&'a Path>,
    /// The most memory the process itself may hold ([`crate::footprint`]), and where that ceiling comes from: past it,
    /// the process is stopped and fails. The processes it starts aren't counted.
    pub(super) memory: Option<(u64, &'a str)>,
    /// Where the process's group is recorded while it runs, in a leased workspace's slot, so the next lease stops it if
    /// this CLI is killed first ([`crate::supervision::reclaim`]).
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(super) running: Option<&'a Path>,
    /// The file the process may publish its result to instead of stdout ([`super::result_file`]): stdout is then only
    /// log, never stopped for its length, and read as the result only when nothing was published.
    pub(super) result: Option<&'a super::result_file::ResultFile>,
    /// The root of the revision's workspace the process runs in, when that isn't the checkout: on Windows, a bare
    /// program is never found there either.
    pub(super) workspace: Option<&'a Path>,
    /// Whether the process is the runner's own (its `git`), found as without `--trust` whatever the run's trust.
    pub(super) own: bool,
}

impl Bounds<'_> {
    /// At most `stdout` bytes on stdout, and no log.
    fn stdout(stdout: usize) -> Self {
        Self {
            stdout,
            drain: stdout,
            log: None,
            memory: None,
            running: None,
            result: None,
            workspace: None,
            own: false,
        }
    }
}

/// What a process that ran wrote: stdout, stderr and, when stdout was only log beside a result it published
/// ([`super::result_file`]), what to show of it.
type Ran = (Vec<u8>, Vec<u8>, Option<Vec<u8>>);

impl Runner {
    pub fn run_argv(
        &self,
        argv: &[String],
        cwd: &Path,
        input: Option<&str>,
        timeout_ms: u64,
        environment: &BTreeMap<String, String>,
    ) -> Result<ProcessOutput> {
        crate::network::ensure_permitted(argv, None, environment)?;
        self.run_bounded(argv, cwd, input, timeout_ms, environment, &Bounds::stdout(8 * 1024 * 1024))
    }

    /// [`Runner::run_argv`] within `bounds`.
    pub(super) fn run_bounded(
        &self,
        argv: &[String],
        cwd: &Path,
        input: Option<&str>,
        timeout_ms: u64,
        environment: &BTreeMap<String, String>,
        bounds: &Bounds<'_>,
    ) -> Result<ProcessOutput> {
        let output = match self.run_within(argv, cwd, input.map(str::as_bytes), timeout_ms, environment, bounds) {
            Ok(output) => output,
            Err(error) => {
                if let Some(output) = error.downcast_ref::<ProcessFailure>() {
                    self.record_output(
                        self.current.lock().expect("revision lock")["ref"].as_str().unwrap_or(""),
                        &String::from_utf8_lossy(&output.stdout),
                        &super::recorded_stderr(&output.stderr(), &String::from_utf8_lossy(&output.printed)),
                    );
                }
                return Err(error);
            }
        };
        let stderr = String::from_utf8_lossy(&output.1).into_owned();
        let stdout = match String::from_utf8(output.0) {
            Ok(stdout) => stdout,
            Err(error) => {
                self.record_output(
                    self.current.lock().expect("revision lock")["ref"].as_str().unwrap_or(""),
                    &String::from_utf8_lossy(error.as_bytes()),
                    &stderr,
                );
                return Err(error).context("Extractor stdout is not UTF-8");
            }
        };
        let printed = output.2.map(|printed| String::from_utf8_lossy(&printed).into_owned());
        Ok(ProcessOutput { stdout, stderr, printed })
    }

    /// How a process this runner starts finds its program: as under `--trust` when the run has it and the process isn't
    /// the runner's `own`, else never in `excluded` ([`Finding`]).
    fn finding<'a>(&self, excluded: &'a [&'a Path], own: bool) -> Finding<'a> {
        if self.trust && !own {
            Finding::Trusted
        } else {
            Finding::Untrusted(excluded)
        }
    }

    fn run_bytes(
        &self,
        argv: &[String],
        cwd: &Path,
        input: Option<&[u8]>,
        timeout_ms: u64,
        environment: &BTreeMap<String, String>,
        maximum: usize,
    ) -> Result<(Vec<u8>, Vec<u8>)> {
        let bounds = Bounds {
            own: true,
            ..Bounds::stdout(maximum)
        };
        self.run_within(argv, cwd, input, timeout_ms, environment, &bounds)
            .map(|(stdout, stderr, _)| (stdout, stderr))
    }

    fn run_within(
        &self,
        argv: &[String],
        cwd: &Path,
        input: Option<&[u8]>,
        timeout_ms: u64,
        environment: &BTreeMap<String, String>,
        bounds: &Bounds<'_>,
    ) -> Result<Ran> {
        self.check_cancelled()?;
        ensure!(
            (1..=super::MAX_TIMEOUT_MS).contains(&timeout_ms),
            "Timeout must be 1-{} ms",
            super::MAX_TIMEOUT_MS
        );
        ensure!(
            !argv.is_empty() && !argv[0].is_empty() && argv.iter().all(|part| !part.contains('\0')),
            "Invalid executable argv"
        );
        // A bare `python3` or `python` runs this machine's Python 3, whatever its launcher is called, and any other
        // name without a directory is found on PATH as the run's trust allows ([`Finding`]). The runner's own `git`
        // is found as without trust, even before the checkout's root is known.
        let excluded: Vec<&Path> = [&*self.repo, cwd].into_iter().chain(bounds.workspace).collect();
        let finding = self.finding(&excluded, bounds.own);
        let own = program::own_program(argv, bounds.own, cfg!(windows));
        let launched = crate::python::launch(&own, environment, finding, cwd)?;
        // Named in a failure as written, not as the file found for it (`node` or `git`, never `node.exe`): a bare
        // Python as the interpreter it runs as, as before.
        let shown = program_name(if bounds.own { argv } else { &launched });
        let found = program::found_bare(&launched, environment, finding).map_err(|error| super::StartFailure {
            program: launched[0].clone(),
            error,
        })?;
        let argv: &[String] = &found;
        let mut group = Group::new()?;
        #[cfg(unix)]
        if let Some(directory) = bounds.running {
            group.record_in(directory)?;
        }
        let mut command = Command::new(&argv[0]);
        command
            .args(&argv[1..])
            .current_dir(cwd)
            .env_clear()
            .envs(environment)
            .envs(batch_environment(&argv[0], environment, finding.excluded()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        group.prepare(&mut command);
        let mut spawned = command.spawn().map_err(|error| super::StartFailure {
            program: argv[0].clone(),
            error,
        })?;
        group.adopt(&mut spawned)?;
        let mut child = ChildGuard(spawned, false, group);
        let mut stdin = child.0.stdin.take().context("Missing child stdin")?;
        let input = input.unwrap_or_default().to_vec();
        let writer = thread::spawn(move || -> std::io::Result<()> { stdin.write_all(&input) });
        let stdout = child.0.stdout.take().context("Missing child stdout")?;
        let stderr = child.0.stderr.take().context("Missing child stderr")?;
        let (sender, receiver) = mpsc::channel();
        // With a result file, stdout may be only log: it is never stopped for its length, and its end is kept too.
        let (drain, tail) = match bounds.result {
            Some(_) => (usize::MAX, STDERR_TAIL),
            None => (bounds.drain, 0),
        };
        let stdout = super::output::read_bounded(Box::new(stdout), bounds.stdout, drain, tail, sender);
        let stderr = super::output::read_tail(Box::new(stderr), STDERR_TAIL, bounds.log.map(Path::to_path_buf));
        let start = Instant::now();
        let mut failure = None;
        let mut timed_out = false;
        let mut watch = crate::footprint::Watch::new(bounds.memory);
        // A result directory written past what a result may hold stops the run.
        let mut overrun = super::result_file::Watch::new(bounds.result);
        let status = loop {
            if let Ok(message) = receiver.try_recv() {
                failure = Some(anyhow!(message));
            }
            if self.cancel.load(Ordering::SeqCst) {
                failure = Some(anyhow!(super::constants::CANCELLED));
            }
            if start.elapsed() > Duration::from_millis(timeout_ms) {
                failure = Some(anyhow!("{shown} timed out after {timeout_ms} ms"));
                timed_out = true;
            }
            if failure.is_none() {
                failure = watch.check(&child.0, || shown.clone());
            }
            failure = failure.or(overrun.check(argv));
            if let Some(status) = child.0.try_wait()? {
                break status;
            }
            if failure.is_some() && !child.1 {
                stop_child_group(&mut child)?;
                child.1 = true;
            }
            thread::sleep(Duration::from_millis(5));
        };
        // Stopped by the runner, or due to be when it ended (a timeout or a cancellation seen as it exited), it published
        // nothing it finished: a container's processes may still be writing until it is removed.
        let stopped = child.1 || failure.is_some();
        if !child.1 {
            stop_child_group(&mut child)?;
            child.1 = true;
        }
        child.2.drain()?;
        let mut read = stdout.join().map_err(|_| anyhow!("Output reader panicked"))?;
        let diagnostic = stderr.join().map_err(|_| anyhow!("Diagnostic reader panicked"))?;
        // Once the process and every one it started have ended, nothing writes its result any more.
        let succeeded = status.success() && failure.is_none();
        let (printed, unpublished) =
            super::result_file::settle(bounds.result, &mut read, bounds.log, (stopped, succeeded), || shown.clone());
        if let Some(error) = unpublished {
            failure.get_or_insert(error);
        }
        let output = read.kept;
        let overflow = read.overflow;
        if let Some(message) = read.failure {
            failure.get_or_insert(anyhow!(message));
        }
        if let Err(error) = writer.join().map_err(|_| anyhow!("Input writer panicked"))?
            && error.kind() != std::io::ErrorKind::BrokenPipe
        {
            failure.get_or_insert(anyhow!(error));
        }
        if !status.success() {
            failure.get_or_insert(anyhow!("{shown} exited with {status}"));
        }
        if let Some(error) = failure {
            return Err(ProcessFailure {
                message: format!("{error:#}"),
                stdout: output,
                stderr: diagnostic,
                timed_out,
                overflow,
                runner_git: false,
                log: None,
                printed: printed.unwrap_or_default(),
            }
            .into());
        }
        Ok((output, diagnostic, printed))
    }

    pub fn git(&self, root: &Path, args: &[&str], input: Option<&[u8]>, maximum: usize) -> Result<Vec<u8>> {
        self.git_with(root, args, input, maximum, &[])
    }

    /// Runs `argv` without a shell in `cwd` with exactly `environment`, under
    /// the same supervision as an extractor (its whole process tree is stopped
    /// on timeout or cancellation), writing stdout and stderr to `log` (the
    /// first `log_limit` bytes; the rest is counted, not kept). For long
    /// commands whose output isn't data, such as an environment's prepare steps. `workspace` is the root of the
    /// revision's workspace `cwd` is in: on Windows, a bare program is never found there either.
    #[expect(clippy::too_many_arguments, reason = "the prepare step's one runner")]
    pub fn run_logged(
        &self,
        argv: &[String],
        cwd: &Path,
        workspace: &Path,
        environment: &BTreeMap<String, String>,
        timeout: Duration,
        log: &Path,
        log_limit: u64,
    ) -> Result<std::process::ExitStatus> {
        self.check_cancelled()?;
        ensure!(
            !argv.is_empty() && !argv[0].is_empty() && argv.iter().all(|part| !part.contains('\0')),
            "Invalid argv"
        );
        let file = Arc::new(Mutex::new((fs::File::create(log)?, 0u64)));
        // As for an extractor ([`Runner::run_within`]).
        let excluded: [&Path; 3] = [&self.repo, workspace, cwd];
        let finding = self.finding(&excluded, false);
        let launched = crate::python::launch(argv, environment, finding, cwd)?;
        let found = program::found_bare(&launched, environment, finding).map_err(|error| super::StartFailure {
            program: launched[0].clone(),
            error,
        })?;
        let argv: &[String] = &found;
        let mut group = Group::new()?;
        let mut command = Command::new(found_from(cwd, &argv[0]));
        command
            .args(&argv[1..])
            .current_dir(cwd)
            .env_clear()
            .envs(environment)
            .envs(batch_environment(&argv[0], environment, finding.excluded()))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        group.prepare(&mut command);
        let mut spawned = command.spawn().map_err(|error| super::StartFailure {
            program: argv[0].clone(),
            error,
        })?;
        group.adopt(&mut spawned)?;
        let mut child = ChildGuard(spawned, false, group);
        let copy = |mut pipe: Box<dyn Read + Send>, file: Arc<Mutex<(fs::File, u64)>>| {
            thread::spawn(move || {
                let mut buffer = [0; 8192];
                while let Ok(count) = pipe.read(&mut buffer) {
                    if count == 0 {
                        break;
                    }
                    let mut guard = file.lock().expect("log lock");
                    let (log, written) = &mut *guard;
                    let keep = (log_limit.saturating_sub(*written) as usize).min(count);
                    if keep > 0 {
                        let _ = log.write_all(&buffer[..keep]);
                    }
                    if keep < count && *written <= log_limit {
                        let _ = log.write_all(b"\n[log truncated]\n");
                    }
                    *written += count as u64;
                }
            })
        };
        let stdout = copy(Box::new(child.0.stdout.take().context("Missing child stdout")?), file.clone());
        let stderr = copy(Box::new(child.0.stderr.take().context("Missing child stderr")?), file.clone());
        let start = Instant::now();
        let mut failure = None;
        let status = loop {
            if self.cancel.load(Ordering::SeqCst) {
                failure = Some(anyhow!(super::constants::CANCELLED));
            }
            if start.elapsed() > timeout {
                failure = Some(anyhow!("Timed out after {} s", timeout.as_secs()));
            }
            if let Some(status) = child.0.try_wait()? {
                break status;
            }
            if failure.is_some() && !child.1 {
                stop_child_group(&mut child)?;
                child.1 = true;
            }
            thread::sleep(Duration::from_millis(20));
        };
        if !child.1 {
            stop_child_group(&mut child)?;
            child.1 = true;
        }
        child.2.drain()?;
        let _ = stdout.join();
        let _ = stderr.join();
        match failure {
            Some(error) => Err(error),
            None => Ok(status),
        }
    }

    /// [`Runner::git`] with extra environment variables, such as `GIT_INDEX_FILE`.
    pub fn git_with(&self, root: &Path, args: &[&str], input: Option<&[u8]>, maximum: usize, extra: &[(&str, &str)]) -> Result<Vec<u8>> {
        self.git_supervised(root, args, input, maximum, extra, GIT_TIMEOUT_MS, None)
    }

    #[expect(clippy::too_many_arguments, reason = "one private runner for every Git command, permitted or not")]
    fn git_supervised(
        &self,
        root: &Path,
        args: &[&str],
        input: Option<&[u8]>,
        maximum: usize,
        extra: &[(&str, &str)],
        timeout_ms: u64,
        permit: Option<&crate::network::Permit>,
    ) -> Result<Vec<u8>> {
        let mut environment = self.environment(&[])?;
        Self::add_git_installation(&mut environment);
        for (name, value) in extra {
            environment.insert((*name).into(), (*value).into());
        }
        for (name, value) in [
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_NO_REPLACE_OBJECTS", "1"),
            ("GIT_OPTIONAL_LOCKS", "0"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_ATTR_NOSYSTEM", "1"),
        ] {
            environment.insert(name.into(), value.into());
        }
        environment.extend(crate::network::git_variables(self));
        let mut argv = vec![
            "git".into(),
            "--no-pager".into(),
            "-c".into(),
            "core.fsmonitor=false".into(),
            "-c".into(),
            "core.hooksPath=/dev/null".into(),
        ];
        argv.extend(args.iter().map(|part| (*part).to_owned()));
        crate::network::ensure_permitted(&argv, permit, &environment)?;
        self.run_bytes(&argv, root, input, timeout_ms, &environment, maximum)
            .map(|(output, _)| output)
            .map_err(|mut error| {
                if let Some(failure) = error.downcast_mut::<ProcessFailure>() {
                    failure.runner_git = true;
                    if failure.timed_out {
                        failure.message = self.git_timeout(args, timeout_ms);
                    }
                }
                error
            })
    }

    pub fn git_text(&self, root: &Path, args: &[&str]) -> Result<String> {
        Ok(String::from_utf8(self.git(root, args, None, 16 * 1024 * 1024)?)?.trim().to_owned())
    }
}

/// The executable `program` resolves to on `PATH`, if any.
pub fn which(program: &str) -> Option<PathBuf> {
    which_in(program, &std::env::var_os("PATH")?)
}

/// The executable `program` resolves to on the search path `path`, if any: on Windows, a bare name with one of the
/// extensions Windows runs a program by, in a pinned order ([`program::search`]).
pub fn which_in(program: &str, path: &std::ffi::OsStr) -> Option<PathBuf> {
    program::search(program, path, cfg!(windows), None)
}

struct ChildGuard(std::process::Child, bool, Group);
impl Drop for ChildGuard {
    fn drop(&mut self) {
        if !self.1
            && let Err(error) = stop_child_group(self)
        {
            eprintln!("projections: child cleanup failed: {error:#}");
        }
        if let Err(error) = self.0.wait() {
            eprintln!("projections: child reap failed: {error}");
        }
    }
}

fn stop_child_group(child: &mut ChildGuard) -> Result<()> {
    child.2.stop(&mut child.0)
}

/// How a failure names a process: a built-in extractor by its ID, anything else
/// by its file name, never by the absolute path it ran from.
pub(super) fn program_name(argv: &[String]) -> String {
    if argv.get(1).map(String::as_str) == Some(crate::extractors::ENTRYPOINT)
        && let Some(id) = argv.get(2)
    {
        return format!("Extractor {id}");
    }
    Path::new(&argv[0])
        .file_name()
        .map_or_else(|| argv[0].clone(), |name| name.to_string_lossy().into_owned())
}

mod program;
#[cfg(test)]
mod tests;
