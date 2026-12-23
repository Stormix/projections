//! Finding a program as a shell or a process launch would, without running it, and asking one found that way what it
//! reports about itself.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// How long a program asked what it reports about itself (`dotnet --list-sdks`, `go env GOVERSION`) may take.
const ASK_LIMIT: Duration = Duration::from_secs(10);

/// What `command` prints on stdout when it exits successfully within [`ASK_LIMIT`]; `None` when it can't start, fails
/// or runs past it, and is killed.
pub(super) fn asked(command: &mut Command) -> Option<String> {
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

/// `program` resolved like a shell would, without running it: a path in the
/// checkout, or the first match on `PATH`.
pub(super) fn find_program(root: &Path, program: &str) -> Option<PathBuf> {
    search(root, program, Path::is_file)
}

/// `program` resolved as a process starts it: like [`find_program`], but only a file it may execute (on Unix, one with
/// an execute bit set), as a launch skips any other on `PATH` and fails on a path to one.
pub(super) fn find_executable(root: &Path, program: &str) -> Option<PathBuf> {
    search(root, program, executable)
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

/// `program`, as a path from `root` or a name on `PATH`, where `accept` takes it.
fn search(root: &Path, program: &str, accept: fn(&Path) -> bool) -> Option<PathBuf> {
    if program.contains('/') || program.contains('\\') {
        let path = root.join(program);
        return accept(&path).then_some(path);
    }
    let path = std::env::var_os("PATH")?;
    let extensions: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".EXE;.CMD;.BAT".into())
            .split(';')
            .map(str::to_owned)
            .chain([String::new()])
            .collect()
    } else {
        vec![String::new()]
    };
    std::env::split_paths(&path).find_map(|directory| {
        // A relative entry, an empty one included, is from where the program starts.
        let directory = if directory.is_relative() { root.join(directory) } else { directory };
        extensions.iter().find_map(|extension| {
            let candidate = directory.join(format!("{program}{extension}"));
            accept(&candidate).then_some(candidate)
        })
    })
}
