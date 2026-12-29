//! Finding a program as a shell or a process launch would, without running it, and asking one found that way what it
//! reports about itself.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// How long a program asked what it reports about itself (`dotnet --list-sdks`, `go env GOVERSION`) may take.
const ASK_LIMIT: Duration = Duration::from_secs(10);

/// What `command` prints on stdout when it exits successfully within [`ASK_LIMIT`]; `None` when it can't start, fails
/// or runs past it, and is killed, or is a batch file, which doctor and explore never run
/// ([`crate::runtime::runs_as_batch`]).
pub(super) fn asked(command: &mut Command) -> Option<String> {
    if crate::runtime::runs_as_batch(&command.get_program().to_string_lossy()) {
        return None;
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < ASK_LIMIT => std::thread::sleep(Duration::from_millis(5)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let mut output = String::new();
    child.stdout.take()?.read_to_string(&mut output).ok()?;
    status.success().then_some(output)
}

/// The file a command that runs only under `--trust` (a custom extractor, a renderer build) would start for `program`,
/// without running it: a path from `directory`, or a name as a trusted run finds it on `PATH`, the checkout's own
/// directories included ([`crate::runtime::trusted`]). Nothing runs, so a report needs no trust to say it.
pub(super) fn find_trusted(directory: &Path, program: &str) -> Option<PathBuf> {
    if program.contains('/') || program.contains('\\') {
        let path = directory.join(program);
        return path.is_file().then_some(path);
    }
    crate::runtime::trusted(program, &std::env::var_os("PATH")?)
}

/// A bare `name` on the search path `path` as a built-in extractor's own runtime starts it, never in the checkout at `root`: on Windows,
/// Rust's `Command` finds a bare name only as an `.exe`, so only `<name>.exe` counts there, not a `.com` or a batch file
/// the runner's own search would take first ([`crate::runtime::spawned`]). A name with a directory or an extension is
/// looked for as it is.
pub(super) fn built_in_program(name: &str, path: &std::ffi::OsStr, root: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) && crate::runtime::is_bare(name) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    };
    crate::runtime::spawned(&name, path, &[root])
}

/// `program` resolved as a process without `--trust` starts it, never in the checkout at `checkout`, `directory` or a
/// relative directory ([`search`]), and only a file it may execute (on Unix, one with
/// an execute bit set), as a launch skips any other on `PATH` and fails on a path to one.
pub(super) fn find_executable(directory: &Path, checkout: &Path, program: &str) -> Option<PathBuf> {
    search(directory, checkout, program, executable)
}

/// Whether `path` is a file this process may start.
pub(super) fn executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// `program`, as a path from `root` or a name on `PATH`, where `accept` takes it. A name is found as a process the
/// runner starts without `--trust` finds it, on every platform: never in the checkout, `root` or a relative directory,
/// and by its absolute path; on Windows a bare one with its pinned extension order ([`crate::runtime::spawned`]).
fn search(root: &Path, checkout: &Path, program: &str, accept: fn(&Path) -> bool) -> Option<PathBuf> {
    if program.contains('/') || program.contains('\\') {
        let path = root.join(program);
        return accept(&path).then_some(path);
    }
    crate::runtime::spawned(program, &std::env::var_os("PATH")?, &[checkout, root]).filter(|found| accept(found))
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn a_built_in_programs_bare_name_is_found_only_as_the_exe_it_starts() {
        let scratch = tempfile::tempdir().unwrap();
        let (first, second, repository) = (
            scratch.path().join("first"),
            scratch.path().join("second"),
            scratch.path().join("repository"),
        );
        for directory in [&first, &second, &repository] {
            std::fs::create_dir_all(directory).unwrap();
        }
        // The runner's own search would take `dotnet.com` or `dotnet.cmd` first; the extractor starts `dotnet.exe`.
        std::fs::write(first.join("dotnet.com"), "").unwrap();
        std::fs::write(first.join("dotnet.cmd"), "").unwrap();
        std::fs::write(second.join("dotnet.exe"), "").unwrap();
        let path = std::env::join_paths([&first, &second]).unwrap();
        assert_eq!(
            super::built_in_program("dotnet", &path, &repository),
            Some(second.join("dotnet.exe"))
        );
    }
}
