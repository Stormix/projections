//! Stopping a build's processes, and finding the program its command names.

#[cfg(windows)]
use std::process::{Command, Stdio};

/// Stops a build's whole process group at once, whatever it does with a request to stop.
pub(super) fn kill_forcefully(pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    kill(pid);
}

/// The program `name` names, found as the runner finds any program a trusted run starts (a build is repository code,
/// which runs only under `--trust`; [`crate::runtime::Finding::Trusted`]): on Windows a bare `npm` or `pnpm`, a `.cmd`
/// script, is found on `path` with its extension, never in a relative directory.
pub(crate) fn program(name: &str, path: Option<&std::ffi::OsStr>) -> std::io::Result<String> {
    crate::runtime::located(name, path, crate::runtime::Finding::Trusted)
}

pub(super) fn kill(pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pid as i32), libc::SIGTERM);
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/pid", &pid.to_string(), "/t", "/f"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::program;
    use std::fs;

    #[test]
    fn a_builds_bare_program_is_found_on_path_with_its_extension_in_the_repository_too() {
        let scratch = tempfile::tempdir().unwrap();
        let (root, machine) = (scratch.path().join("repository"), scratch.path().join("machine"));
        fs::create_dir_all(root.join("node_modules").join(".bin")).unwrap();
        fs::create_dir_all(&machine).unwrap();
        fs::write(root.join("node_modules").join(".bin").join("npm.cmd"), "").unwrap();
        fs::write(machine.join("npm.cmd"), "").unwrap();
        // A build is trusted: the repository's own `node_modules\.bin` on PATH is found first.
        let both = std::env::join_paths([root.join("node_modules").join(".bin"), machine.clone()]).unwrap();
        let found = program("npm", Some(&both)).unwrap();
        assert_eq!(found, root.join("node_modules").join(".bin").join("npm.cmd").to_string_lossy());
        // Never a relative directory.
        assert!(program("npm", Some(std::ffi::OsStr::new("node_modules"))).is_err());
    }
}
