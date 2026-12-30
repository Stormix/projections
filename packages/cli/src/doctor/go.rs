//! Whether the `go` a Go built-in runs is as new as the module needs. The built-ins run it with `GOTOOLCHAIN=local`,
//! so one older than the `go` line of the module's `go.mod` (or its workspace's `go.work`) fails every extraction with
//! "go.mod requires go >= …"; and offline, one granted `GOTOOLCHAIN=auto` can't download the toolchain it would switch
//! to. The rules are the extractor's own ([`go_toolchain`]): this reads the requirement without running the module's
//! Go, and asks the `go` the extractor would run (never one inside the checkout) only for its version, with
//! `GOTOOLCHAIN=local`, so asking downloads nothing.

use projections_extractor_catalog::candidacy::go_toolchain;
use serde_json::Value;
use std::{
    cmp::Ordering,
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
};

/// The built-in extractors that run the module's `go` through the Go SDK module.
const BUILTINS: [&str; 2] = ["go-public-api", "go-request-flows"];

/// The `GOTOOLCHAIN` mode that lets Go switch to a newer toolchain the module asks for, downloading it: alone (`auto`,
/// from its own) or after a name (`go1.27.4+auto`).
const SWITCHES: &str = "auto";

/// The `GOTOOLCHAIN` mode that switches only to a toolchain found on `PATH` (`go1.27.5`), which explore doesn't follow.
const ON_PATH: &str = "path";

/// The variable that names the workspace (`go.work`) Go reads, or turns workspaces `off`.
const WORKSPACE_VARIABLE: &str = "GOWORK";

/// Where a module cache keeps the toolchains Go downloaded as modules (`golang.org/toolchain`).
const TOOLCHAIN_MODULES: &str = "cache/download/golang.org/toolchain/@v";

/// The variables `go env GOVERSION` is asked with, beside `PATH`: those that locate the user's Go configuration.
const ASKED_WITH: [&str; 6] = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "SystemRoot"];

/// Which Go a `GOTOOLCHAIN` runs: the one it starts from (`named`, else the `go` the extractor runs), and whether it
/// `switches` to a newer one the module asks for.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Policy {
    named: Option<String>,
    switches: bool,
}

impl Policy {
    /// The policy of the `GOTOOLCHAIN` the extractor runs Go with: `local` unless the definition grants another.
    /// `None` for one that finds toolchains on `PATH`, or that isn't a Go version.
    fn of(value: Option<&str>) -> Option<Self> {
        let value = value.unwrap_or(go_toolchain::LOCAL);
        let (start, mode) = value.split_once('+').map_or((value, None), |(start, mode)| (start, Some(mode)));
        let switches = match (start, mode) {
            (SWITCHES, None) => {
                return Some(Self {
                    named: None,
                    switches: true,
                });
            }
            (ON_PATH, None) | (_, Some(ON_PATH)) => return None,
            (_, Some(SWITCHES)) => true,
            (_, None) => false,
            (_, Some(_)) => return None,
        };
        let named = match start {
            go_toolchain::LOCAL => None,
            name => Some(name.strip_prefix("go").filter(|version| go_toolchain::valid(version))?.to_owned()),
        };
        Some(Self { named, switches })
    }
}

/// Why the `go` that `definition` (a Go built-in's, of the project at `project` in the checkout at `root`) runs is
/// older than the module needs, naming the version and what to do.
pub(crate) fn need(root: &Path, project: &Path, definition: &Value) -> Option<String> {
    let variable = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    let offline = crate::network::declared::offline_in(root);
    let caches = caches(super::toolchains::granted(definition, variable), variable);
    unmet(
        root,
        project,
        definition,
        super::toolchains::granted(definition, variable),
        offline,
        &caches,
        |go: &Path| version(go, root),
    )
}

/// [`need`], with `granted` reading the extractor's environment, whether it runs `offline`, the module `caches` Go may
/// find a toolchain in, and `version` asking a `go` for its `go env GOVERSION`.
fn unmet(
    root: &Path,
    project: &Path,
    definition: &Value,
    granted: impl Fn(&str) -> Option<String>,
    offline: bool,
    caches: &[PathBuf],
    version: impl Fn(&Path) -> Option<String>,
) -> Option<String> {
    let inputs = &definition["inputs"];
    // A prebuilt helper runs Go as it finds it, not with the built-ins' environment.
    if !BUILTINS.contains(&definition["extractor"].as_str()?) || inputs.get("goHelperPath").is_some() {
        return None;
    }
    let module = project.join(inputs["module"].as_str().unwrap_or_default());
    // Go finds a workspace's go.work anywhere above the module, unless GOWORK says which or turns it off; one above the
    // checkout is no business of its.
    let requirement = go_toolchain::requirement(root, &module, granted(WORKSPACE_VARIABLE).as_deref())?;
    let policy = Policy::of(granted(go_toolchain::VARIABLE).as_deref())?;
    let file = requirement
        .file
        .strip_prefix(project)
        .or_else(|_| requirement.file.strip_prefix(root))
        .unwrap_or(&requirement.file)
        .to_string_lossy()
        .replace('\\', "/");
    let go = executable(root, inputs)?;
    let installed = || go_toolchain::running(&version(&go)?);
    let starts = match &policy.named {
        Some(named) => named.clone(),
        None => installed()?,
    };
    // Switching, it runs the newest of where it starts and what the module asks for; otherwise where it starts.
    let runs = match requirement.newest() {
        Some(asked) if policy.switches && go_toolchain::compare(asked, &starts) == Ordering::Greater => asked.to_owned(),
        _ => starts.clone(),
    };
    let shown = go.display();
    if let Some(needed) = requirement.go.as_deref()
        && go_toolchain::compare(&runs, needed) == Ordering::Less
    {
        return Some(match &policy.named {
            None => format!(
                "{file} requires Go {needed}, but {shown} is Go {runs}, and the Go built-ins run it with GOTOOLCHAIN=local, so it never switches toolchains by itself: {}",
                go_toolchain::remedy(needed)
            ),
            Some(named) => format!(
                "{file} requires Go {needed}, but the GOTOOLCHAIN the definition grants runs go{named}, which never switches toolchains by itself: grant GOTOOLCHAIN=auto (or go{needed}) instead, or stop granting it and install Go {needed} first on PATH or in inputs.goPath"
            ),
        });
    }
    // Another toolchain than this `go` is downloaded unless a module cache holds it, and offline it can't be.
    if !offline || holds(caches, &runs) {
        return None;
    }
    let installed = installed()?;
    if go_toolchain::compare(&runs, &installed) == Ordering::Equal {
        return None;
    }
    let asks = match &policy.named {
        Some(named) if *named == runs => format!("The GOTOOLCHAIN the definition grants runs Go {runs}"),
        _ => format!("{file} asks for Go {runs}"),
    };
    Some(format!(
        "{asks}, but {shown} is Go {installed}, and offline Go can't download go{runs}, which no module cache here holds: install Go {runs} and put it first on PATH or name it in inputs.goPath, or run without --offline so Go downloads it"
    ))
}

/// The `go` that `inputs.goPath` names (default `go`), as the extractor resolves it; `None` when it isn't there, which
/// the missing-program check reports, or is the checkout's own, however it is reached (a relative path, an absolute one,
/// a `PATH` entry or a link into the checkout): doctor and explore run no repository code.
fn executable(root: &Path, inputs: &Value) -> Option<PathBuf> {
    let configured = inputs["goPath"].as_str().unwrap_or("go");
    let found = if configured.contains(['/', '\\']) {
        let path = Path::new(configured);
        path.is_absolute().then(|| path.to_owned())?
    } else {
        // Found as the extractor starts it: on Windows, as an `.exe`, and never in the checkout or a relative directory.
        super::lookup::built_in_program(configured, &std::env::var_os("PATH")?, root)?
    };
    // Named or found, only the file that starts as it is, outside the checkout ([`crate::runtime::admissible`]): on
    // Windows, a path Rust would start `<path>.exe` for instead isn't probed.
    crate::runtime::admissible(&found, &[root]).then_some(found)
}

/// What `go env GOVERSION` reports for `go` (`go1.27.4`), asked away from any checkout with `GOTOOLCHAIN=local`, so it
/// never switches to (and downloads) another; `None` when it fails or runs past a few seconds, or is a batch file, which
/// doctor never runs ([`super::lookup::asked`]). Remembered for the life of the process.
fn version(go: &Path, root: &Path) -> Option<String> {
    type Reported = Mutex<HashMap<PathBuf, Option<String>>>;
    static REPORTED: OnceLock<Reported> = OnceLock::new();
    if let Some(reported) = REPORTED.get_or_init(Reported::default).lock().expect("Go version lock").get(go) {
        return reported.clone();
    }
    let environment: std::collections::BTreeMap<String, String> = std::iter::once("PATH")
        .chain(ASKED_WITH)
        .filter_map(|name| Some((name.to_owned(), std::env::var(name).ok()?)))
        .collect();
    // Away from the checkout, in a fresh directory outside it, or not at all.
    let away = crate::runtime::probe_directory(&[root])?;
    // What it runs by a bare name is never found in the checkout, a relative directory or where it runs.
    let searched = crate::runtime::probe_path(&environment, &[root, away.path()]);
    let reported = super::lookup::asked(
        Command::new(go)
            .args(["env", "GOVERSION"])
            .current_dir(away.path())
            .env_clear()
            .envs(environment)
            .envs(searched)
            .env(go_toolchain::VARIABLE, go_toolchain::LOCAL)
            .env(WORKSPACE_VARIABLE, "off"),
    );
    REPORTED
        .get_or_init(Reported::default)
        .lock()
        .expect("Go version lock")
        .insert(go.to_owned(), reported.clone());
    reported
}

/// The module caches a Go built-in's `go` may find a downloaded toolchain in: the one the definition grants
/// (`granted`), Projections' own, and the user's default one, which the built-ins give Projections' own what it holds
/// of the toolchain the module asks for. `variable` reads this process's environment.
fn caches(granted: impl Fn(&str) -> Option<String>, variable: impl Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let mut caches: Vec<PathBuf> = granted("GOMODCACHE").into_iter().map(PathBuf::from).collect();
    caches.extend(
        crate::cache::base()
            .ok()
            .map(|base| crate::toolchain_caches::GO_MODULES.path(&base)),
    );
    caches.extend(variable("GOMODCACHE").map(PathBuf::from));
    let gopath = variable("GOPATH")
        .and_then(|gopath| std::env::split_paths(&gopath).next())
        .or_else(|| variable(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|home| Path::new(&home).join("go")));
    caches.extend(gopath.map(|gopath| gopath.join("pkg").join("mod")));
    caches
}

/// Whether one of `caches` holds toolchain `version` for some platform, as Go downloaded it.
fn holds(caches: &[PathBuf], version: &str) -> bool {
    let prefix = format!("v0.0.1-go{version}.");
    caches.iter().any(|cache| {
        std::fs::read_dir(cache.join(TOOLCHAIN_MODULES))
            .into_iter()
            .flatten()
            .flatten()
            .any(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                name.starts_with(&prefix) && name.ends_with(".zip")
            })
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use std::path::{Path, PathBuf};

    /// A checkout holding a module whose `go.mod` says `go`, and a `go` outside it.
    fn checkout(go_mod: &str) -> (tempfile::TempDir, tempfile::TempDir, PathBuf) {
        let checkout = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(checkout.path().join("server")).unwrap();
        std::fs::write(checkout.path().join("server/go.mod"), go_mod).unwrap();
        let tools = tempfile::tempdir().unwrap();
        let go = tools.path().join("go");
        std::fs::write(&go, "").unwrap();
        // Doctor asks only a `go` that would start ([`crate::runtime::admissible`]).
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&go, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        (checkout, tools, go)
    }

    fn unmet(root: &Path, definition: &serde_json::Value, granted: &[(&str, &str)], offline: bool, caches: &[PathBuf]) -> Option<String> {
        let granted = |name: &str| granted.iter().find(|(key, _)| *key == name).map(|(_, value)| (*value).to_owned());
        super::unmet(root, root, definition, granted, offline, caches, |_| Some("go1.27.4".to_owned()))
    }

    #[test]
    fn a_go_older_than_the_module_requires_is_an_install_need_naming_both_fixes() {
        let (root, _tools, go) = checkout("module example.com/server\n\ngo 1.27.5\n");
        let api = json!({"extractor": "go-public-api", "inputs": {"module": "server", "goPath": go.display().to_string()}});
        let found = unmet(root.path(), &api, &[], false, &[]).unwrap();
        assert!(
            found.starts_with(&format!("server/go.mod requires Go 1.27.5, but {} is Go 1.27.4", go.display())),
            "{found}"
        );
        assert!(
            found.contains("install Go 1.27.5 and put it first on PATH or name it in inputs.goPath"),
            "{found}"
        );
        assert!(
            found.contains("set GOTOOLCHAIN=auto and grant it through execution.environment"),
            "{found}"
        );
        // go-request-flows runs the same go; a granted GOTOOLCHAIN=local changes nothing.
        let flows = json!({"extractor": "go-request-flows", "inputs": {"module": "server", "goPath": go.display().to_string()}});
        assert_eq!(unmet(root.path(), &flows, &[("GOTOOLCHAIN", "local")], false, &[]), Some(found));
        // A go as new as the go line needs nothing, whatever the toolchain line prefers.
        std::fs::write(root.path().join("server/go.mod"), "module m\n\ngo 1.27.4\n\ntoolchain go1.28.0\n").unwrap();
        assert_eq!(unmet(root.path(), &api, &[], false, &[]), None);
    }

    #[test]
    fn a_go_allowed_to_switch_needs_an_install_only_offline_without_the_toolchain_cached() {
        let (root, _tools, go) = checkout("module m\n\ngo 1.27.5\n\ntoolchain go1.28.1\n");
        let api = json!({"extractor": "go-public-api", "inputs": {"module": "server", "goPath": go.display().to_string()}});
        let auto = [("GOTOOLCHAIN", "auto")];
        // Online, Go downloads it: the network need says so.
        assert_eq!(unmet(root.path(), &api, &auto, false, &[]), None);
        let found = unmet(root.path(), &api, &auto, true, &[]).unwrap();
        assert!(found.starts_with("server/go.mod asks for Go 1.28.1"), "{found}");
        assert!(found.contains("offline Go can't download go1.28.1"), "{found}");
        assert!(found.contains("run without --offline"), "{found}");
        assert!(unmet(root.path(), &api, &[("GOTOOLCHAIN", "go1.27.4+auto")], true, &[]).is_some());
        // A module cache that holds it serves it offline.
        let cache = tempfile::tempdir().unwrap();
        let toolchains = cache.path().join(super::TOOLCHAIN_MODULES);
        std::fs::create_dir_all(&toolchains).unwrap();
        std::fs::write(toolchains.join("v0.0.1-go1.28.1.linux-amd64.zip"), "").unwrap();
        assert_eq!(unmet(root.path(), &api, &auto, true, &[cache.path().to_owned()]), None);
        // One found on PATH isn't followed.
        assert_eq!(unmet(root.path(), &api, &[("GOTOOLCHAIN", "path")], true, &[]), None);
    }

    #[test]
    fn a_toolchain_the_definition_names_must_be_new_enough_and_offline_cached() {
        let (root, _tools, go) = checkout("module m\n\ngo 1.27.5\n");
        let api = json!({"extractor": "go-public-api", "inputs": {"module": "server", "goPath": go.display().to_string()}});
        // Named outright, it never switches, so one older than the go line fails whatever is installed.
        let found = unmet(root.path(), &api, &[("GOTOOLCHAIN", "go1.27.4")], false, &[]).unwrap();
        assert!(
            found.starts_with("server/go.mod requires Go 1.27.5, but the GOTOOLCHAIN the definition grants runs go1.27.4"),
            "{found}"
        );
        assert!(found.contains("grant GOTOOLCHAIN=auto (or go1.27.5) instead"), "{found}");
        // One new enough is downloaded: online that's the network need, offline an install unless it's cached.
        let named = [("GOTOOLCHAIN", "go1.28.1")];
        assert_eq!(unmet(root.path(), &api, &named, false, &[]), None);
        let found = unmet(root.path(), &api, &named, true, &[]).unwrap();
        assert!(found.starts_with("The GOTOOLCHAIN the definition grants runs Go 1.28.1"), "{found}");
        let cache = tempfile::tempdir().unwrap();
        let toolchains = cache.path().join(super::TOOLCHAIN_MODULES);
        std::fs::create_dir_all(&toolchains).unwrap();
        std::fs::write(toolchains.join("v0.0.1-go1.28.1.darwin-arm64.zip"), "").unwrap();
        assert_eq!(unmet(root.path(), &api, &named, true, &[cache.path().to_owned()]), None);
    }

    #[test]
    fn a_workspace_above_a_nested_project_is_the_modules() {
        let (root, _tools, go) = checkout("module m\n\ngo 1.27.0\n");
        std::fs::write(root.path().join("go.work"), "go 1.27.6\n\nuse ./server\n").unwrap();
        let project = root.path().join("server");
        let api = json!({"extractor": "go-public-api", "inputs": {"goPath": go.display().to_string()}});
        let version = |_: &Path| Some("go1.27.4".to_owned());
        let found = super::unmet(root.path(), &project, &api, |_| None, false, &[], version).unwrap();
        assert!(found.starts_with("go.work requires Go 1.27.6"), "{found}");
        // Granted GOWORK=off, Go reads only the module's go.mod.
        let off = |name: &str| (name == "GOWORK").then(|| "off".to_owned());
        assert_eq!(super::unmet(root.path(), &project, &api, off, false, &[], version), None);
    }

    #[test]
    fn nothing_is_asked_of_a_go_in_the_checkout_or_a_prebuilt_helper() {
        let (root, _tools, go) = checkout("module m\n\ngo 1.27.5\n");
        let asked = std::cell::Cell::new(false);
        let version = |_: &Path| {
            asked.set(true);
            Some("go1.27.4".to_owned())
        };
        std::fs::write(root.path().join("go"), "").unwrap();
        let owned = root.path().join("go").display().to_string();
        for inputs in [
            json!({"module": "server", "goPath": "./go"}),
            json!({"module": "server", "goPath": owned}),
            json!({"module": "server", "goPath": go.display().to_string(), "goHelperPath": "/opt/helper"}),
        ] {
            let api = json!({"extractor": "go-public-api", "inputs": inputs});
            assert_eq!(super::unmet(root.path(), root.path(), &api, |_| None, false, &[], version), None);
        }
        assert!(!asked.get());
        // Other extractors need nothing.
        let deps = json!({"extractor": "go-dependencies", "inputs": {"module": "server", "goPath": go.display().to_string()}});
        assert_eq!(super::unmet(root.path(), root.path(), &deps, |_| None, false, &[], version), None);
        assert!(!asked.get());
    }

    #[cfg(unix)]
    #[test]
    fn a_named_go_is_asked_only_when_it_would_start_as_named_outside_the_checkout() {
        use std::os::unix::fs::PermissionsExt;
        let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let named = |go: &Path| json!({"goPath": go.display().to_string()});
        let inside = checkout.path().join("go");
        let outside = machine.path().join("go");
        for go in [&inside, &outside] {
            std::fs::write(go, "").unwrap();
            std::fs::set_permissions(go, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(super::executable(checkout.path(), &named(&outside)), Some(outside.clone()));
        assert_eq!(super::executable(checkout.path(), &named(&inside)), None);
        // One that wouldn't start isn't asked.
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(super::executable(checkout.path(), &named(&outside)), None);
    }

    #[cfg(unix)]
    #[test]
    fn doctor_asks_go_from_a_fresh_directory_of_its_own() {
        use std::os::unix::fs::PermissionsExt;
        let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        // It answers only from a probe's own fresh, empty directory, never the shared temporary directory.
        let script = "#!/bin/sh\ncase \"$(basename \"$PWD\")\" in projections-probe-*) [ -z \"$(ls -A)\" ] && echo go1.27.4;; esac\n";
        let go = machine.path().join("go");
        std::fs::write(&go, script).unwrap();
        std::fs::set_permissions(&go, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(super::version(&go, checkout.path()).as_deref().map(str::trim), Some("go1.27.4"));
    }
}
