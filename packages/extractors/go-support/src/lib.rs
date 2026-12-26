//! Go toolchain support shared by the Go extractors.
//!
//! Runs a program of the Go SDK module (`packages/extractors/sdk-go`, or a
//! compatible prebuilt one) with the project's own Go toolchain. The module
//! uses only the Go standard library, so building it needs neither network
//! access nor a module cache. Each Go built-in is a command of its own
//! (`cmd/<id>`) that reads the extractor request on stdin, as an extension of
//! it does ([`run_program`]). The legacy helper (`internal/helper`), whose
//! `packages` mode reports the loaded packages ([`run_helper`]), is a smoke test
//! of loading that no built-in runs any more.
//!
//! A built-in that runs none of the repository's code runs its program with the machine's Go instead, isolated, without
//! `--trust` ([`run_machine_program`]).
//!
//! It also reads Go source without Go where the CLI must, before any program runs: whether a file registers ORM models
//! ([`registrations`]), as `go-orm-schema`'s program reads it, so `projections explore` proposes that built-in only
//! where one does.

use anyhow::{Context as _, Result, ensure};
use projections_extractor_sdk::{
    Context, Diagnostic, Failed, Scratch, ToolCommand, fail, input, parse_json, path, repository_path, strings, tool_failure,
};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

mod failure;
mod lex;
mod machine;
mod modules;
pub mod registrations;
mod relevance;
pub mod toolchain;
pub use machine::{GO, run_machine_program};
use modules::runner_cache;
pub use relevance::package_sources;

/// Where installed distributions keep the Go SDK module's source.
pub const HELPER_ASSET: &str = "helpers/go";

/// The legacy helper's package in the Go SDK module: a smoke test of loading, which no built-in runs.
pub const LEGACY_HELPER: &str = "./internal/helper";

/// The oldest toolchain that builds the Go SDK module; matches its `go.mod`.
pub const MINIMUM_GO: (u64, u64) = (1, 24);

/// The toolchain requirement, as reported for `extractor`.
pub fn requirement(extractor: &str) -> String {
    format!(
        "`{extractor}` requires the repository's Go toolchain (`go` {}.{} or newer) on `PATH` or `inputs.goPath`",
        MINIMUM_GO.0, MINIMUM_GO.1
    )
}

/// `inputs.patterns`: Go package patterns, default `["./..."]`, never flags.
pub fn patterns(definition: &Value) -> Result<Vec<String>> {
    let read = || {
        let patterns = match definition["inputs"].get("patterns") {
            Some(v) => strings(v, "inputs.patterns")?,
            None => vec!["./...".into()],
        };
        ensure!(
            !patterns.is_empty() && !patterns.iter().any(|p| p.starts_with('-')),
            "inputs.patterns must contain Go package patterns, not command flags"
        );
        Ok(patterns)
    };
    read().map_err(|error| {
        fail(
            "inputs.patterns isn't a list of Go package patterns: set it to patterns relative to the module, such as ./..., not command flags",
            Some(Diagnostic::new(format!("{error:#}"))),
        )
    })
}

/// `inputs.module`: the Go module's directory relative to the repository root,
/// `/`-separated, or `None` for the root itself (the default). It must stay
/// inside the repository.
pub fn module(definition: &Value) -> Result<Option<String>> {
    if definition["inputs"].get("module").is_none_or(Value::is_null) {
        return Ok(None);
    }
    let module = input(definition, "module", None)
        .and_then(|module| repository_path(module).context("inputs.module must be a directory inside the repository"))
        .map_err(invalid_module)?;
    Ok((!module.is_empty()).then_some(module))
}

/// `error`, of an `inputs.module` that isn't a directory inside the repository (or reaches it through a symlink), as
/// the Go built-ins report it.
pub fn invalid_module(error: anyhow::Error) -> anyhow::Error {
    failure::failing(
        "inputs.module isn't a directory inside the repository: set it to the Go module's directory, relative to the repository's root",
        None,
        error,
    )
}

/// Runs the legacy helper's `mode` over `patterns` in the module directory
/// ([`module`], default the repository root) and returns its parsed JSON output.
///
/// With `inputs.goHelperPath` the prebuilt helper runs directly. Otherwise the
/// shipped helper source runs with `go run` using the repository's Go (see
/// [`run_program`]).
pub fn run_helper(cx: &Context, mode: &str, patterns: Vec<String>) -> Result<Value> {
    let (root, d) = (cx.root(), cx.definition());
    let directory = match module(d)? {
        // Refuses symlinks on the way, so the module stays inside the repository.
        Some(module) => path(root, &module, false, false).map_err(invalid_module)?,
        None => root.to_path_buf(),
    };
    let mut args = vec![mode.to_owned(), "-dir".into(), directory.to_string_lossy().into_owned()];
    args.extend(patterns);
    run_program(cx, LEGACY_HELPER, args, None)
}

/// Runs `package`, a program of the Go SDK module, with `args` and, when given,
/// `stdin`, and returns its parsed JSON output.
///
/// With `inputs.goHelperPath` that prebuilt program runs directly. Otherwise the
/// shipped Go SDK module's `package` runs with `go run` using the repository's
/// Go (`inputs.goPath`, default `go`), which must be at least [`MINIMUM_GO`];
/// Go uses the build and module caches the runner gives every extractor in
/// `GOCACHE` and `GOMODCACHE` (Projections' own, kept to a budget; the module
/// cache given what the user's own holds of the module versions `go.sum` names,
/// [`modules::seed`]), a private `GOPATH`, a private `GOTMPDIR` in the temporary
/// directory and `GOTOOLCHAIN=local`, plus any `GOPATH`, `GOMODCACHE`,
/// `GOTOOLCHAIN` and `GOFLAGS` granted through `execution.environment`. Without
/// the runner's module cache, a granted `GOMODCACHE` or else the user's own is
/// used as it is.
pub fn run_program(cx: &Context, package: &str, args: Vec<String>, stdin: Option<&str>) -> Result<Value> {
    cx.require_trust()?;
    let (root, d) = (cx.root(), cx.definition());
    let extractor = cx.extractor();
    let requirement = requirement(extractor);
    // The module's directory, whose go.sum names the versions the runner's module cache is given.
    let directory = match module(d)? {
        // Refuses symlinks on the way, so the module stays inside the repository.
        Some(module) => path(root, &module, false, false).map_err(invalid_module)?,
        None => root.to_path_buf(),
    };
    if d["inputs"].get("goHelperPath").is_some() {
        let executable = input(d, "goHelperPath", None).map_err(|error| {
            fail(
                "inputs.goHelperPath isn't a program: set it to the prebuilt helper's path, or remove it to run the shipped one with go",
                Some(Diagnostic::new(format!("{error:#}"))),
            )
        })?;
        // A prebuilt helper runs `go` too, so the runner's module cache is seeded for it as well: best effort, since
        // it may run without a `go` to ask where the user's module cache is.
        if runner_cache(cx, "GOMODCACHE") {
            let _ = modules::seed(
                cx,
                root,
                &go_executable(d, root)?,
                &BTreeMap::new(),
                &modules::sums(root, &directory),
            );
        }
        return reading(cx.tool(executable).args(args).dir(root), stdin).run_json();
    }
    let helper = cx.helper(HELPER_ASSET, Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("sdk-go"))?;
    if !helper.join("go.mod").is_file() || !helper.join(package).is_dir() {
        return Err(fail(
            "This installation of Projections lacks the Go SDK module the extractor runs: install Projections again",
            Some(Diagnostic::new(format!(
                "`{extractor}` requires the installed Go SDK module (`go.mod` and `{package}`)"
            ))),
        ));
    }
    let scratch = Scratch::temporary("go")?;
    let executable = go_executable(d, root)?;
    // Go builds in `go-build*` directories under GOTMPDIR (default: the system's
    // temporary directory) and leaves them behind when it is killed, for example
    // on a timeout. This one is removed when the extraction ends, and the runner
    // removes the temporary directory it gave the extractor however it ends.
    let work = Scratch::temporary("go-work")?;
    let mut env = go_environment(d, cx, &scratch.0, &executable)?;
    env.insert("GOTMPDIR".into(), work.0.to_string_lossy().into_owned());
    let output = cx
        .tool(&executable)
        .args(["env", "GOVERSION"])
        .dir(&helper)
        .envs(env.clone())
        .purpose("Checking the Go toolchain's version")
        .run()
        .map(|output| output.stdout)
        .map_err(|error| failure::failing(&no_go(), None, error.context(requirement.clone())))?;
    if go_version(&output).is_some_and(|found| found < MINIMUM_GO) {
        return Err(fail(
            no_go(),
            Some(Diagnostic::new(format!("{requirement}; found {}", output.trim()))),
        ));
    }
    if !env.contains_key("GOMODCACHE") {
        let Some(cache) = user_setting(cx, &helper, &executable, &env, "GOMODCACHE")? else {
            return Err(fail(
                "Go doesn't say where its module cache is: set GOMODCACHE, or HOME or GOPATH, and grant it through execution.environment",
                Some(Diagnostic::new(
                    "Cannot determine the Go module cache from `go env GOMODCACHE`. \
                     Set GOMODCACHE (or HOME/GOPATH) and grant it through execution.environment",
                )),
            ));
        };
        env.insert("GOMODCACHE".into(), cache);
    }
    // The runner's module cache is given what the user's own holds, so nothing they
    // already downloaded is fetched again.
    if runner_cache(cx, "GOMODCACHE") {
        modules::seed(cx, &helper, &executable, &env, &modules::sums(root, &directory))?;
    }
    // The runner gives every extractor its own build cache; without one (run by
    // hand, or by another host), the user's, else a private one.
    if !env.contains_key("GOCACHE") {
        // The build cache only speeds builds up, so a private one is a safe fallback.
        let cache = user_setting(cx, &helper, &executable, &env, "GOCACHE")?
            .unwrap_or_else(|| scratch.0.join("cache").to_string_lossy().into_owned());
        env.insert("GOCACHE".into(), cache);
    }
    // The module has no requirements, so it builds without the module cache or
    // network whatever the project's GOFLAGS say; the flag stays on the command
    // line so GOFLAGS for the project's own `go list` is untouched.
    let command = cx.tool(&executable).args(["run", "-mod=mod", package]).args(args).dir(&helper);
    run_go(cx, reading(command, stdin), &executable, env)
}

/// The failure's summary when no Go new enough to build the Go SDK module runs.
fn no_go() -> String {
    format!(
        "Go {}.{} or newer isn't installed: install it on PATH, or name its go executable in inputs.goPath",
        MINIMUM_GO.0, MINIMUM_GO.1
    )
}

/// `command`, reading `stdin` when there is one.
fn reading<'cx>(command: ToolCommand<'cx>, stdin: Option<&str>) -> ToolCommand<'cx> {
    match stdin {
        Some(stdin) => command.stdin(stdin),
        None => command,
    }
}

/// The Go executable `inputs.goPath` names (default `go`), a relative path resolved in the repository.
fn go_executable(d: &Value, root: &Path) -> Result<String> {
    let resolve = || -> Result<String> {
        let executable = input(d, "goPath", Some("go"))?;
        Ok(if executable.contains(['/', '\\']) && !Path::new(executable).is_absolute() {
            path(root, executable, false, false)?.to_string_lossy().into_owned()
        } else {
            executable.to_owned()
        })
    };
    resolve().map_err(|error| {
        fail(
            "inputs.goPath isn't a Go executable: set it to go's name, or its path, absolute or relative to the repository",
            Some(Diagnostic::new(format!("{error:#}"))),
        )
    })
}

/// Variables that locate the user's own Go configuration (`go env -w` settings)
/// and default caches.
const GO_CONFIGURATION: [&str; 11] = [
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "home",
    "GOENV",
    "GOPATH",
    "GOMODCACHE",
    "GOCACHE",
];

/// The [`GO_CONFIGURATION`] variables that only locate the user's configuration;
/// the rest are caches and `GOPATH`, which [`go_environment`] decides.
const USER_CONFIGURATION: &[&str] = GO_CONFIGURATION.split_at(8).0;

/// Runs `command`, the helper run by `executable`, in exactly [`build_environment`] of `env`.
fn run_go(cx: &Context, command: ToolCommand<'_>, executable: &str, env: BTreeMap<String, String>) -> Result<Value> {
    let environment = build_environment(cx, env)?;
    let output = command
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| match toolchain_advice(&format!("{error:#}")) {
            // Its own words win over what the helper reported (`go list failed`), which names only Go's error.
            Some(advice) => error.context(Failed {
                summary: toolchain::NEWER_GO_NEEDED.to_owned(),
                first: Some(Diagnostic::new(advice)),
            }),
            None => tool_failure(executable, error),
        })?;
    parse_json(&output.stdout).context("Extractor tool did not produce valid JSON")
}

/// The base environment, `env` and the definition's grants except those that
/// only locate the user's Go configuration: they serve [`user_setting`], and the
/// build never reads the user's `go env -w` settings.
fn build_environment(cx: &Context, env: BTreeMap<String, String>) -> Result<BTreeMap<String, String>> {
    let granted: Vec<String> = cx
        .granted()?
        .into_iter()
        .filter(|name| !USER_CONFIGURATION.contains(&name.as_str()))
        .collect();
    let mut environment = cx.environment(&granted);
    environment.extend(env);
    Ok(environment)
}

/// What to do when the module needs a newer Go than the one that ran, which `GOTOOLCHAIN=local` keeps from switching,
/// as Go's failure says ([`toolchain::reported`]).
fn toolchain_advice(failure: &str) -> Option<String> {
    let (needed, running) = toolchain::reported(failure)?;
    Some(toolchain::advice(&needed, &running))
}

/// A cache directory the user's own Go configuration selects, such as
/// `GOMODCACHE` or `GOCACHE`, so dependencies already downloaded and packages
/// already built are reused: what `go env <name>` reports, or `None` when it
/// reports no absolute directory (for example `GOCACHE=off`).
pub(crate) fn user_setting(
    cx: &Context,
    helper: &Path,
    executable: &str,
    env: &BTreeMap<String, String>,
    name: &str,
) -> Result<Option<String>> {
    let mut query = cx.environment(&cx.granted()?);
    query.extend(env.clone());
    query.remove("GOPATH");
    query.extend(cx.environment(&GO_CONFIGURATION.map(String::from)));
    // Any toolchain reports the same settings, so the one that runs never switches (downloading another) to answer.
    query.insert("GOTOOLCHAIN".into(), "local".into());
    // The runner's caches are Projections' own, never where the user's are.
    for variable in ["GOCACHE", "GOMODCACHE"] {
        if runner_cache(cx, variable) {
            query.remove(variable);
        }
    }
    cx.require_trust()?;
    let output = cx
        .tool(executable)
        .args(["env", name])
        .dir(helper)
        .env_clear()
        .envs(query)
        .skip_trust_check()
        .purpose("Locating the user's Go caches")
        .run_reporting()
        .map_err(|error| tool_failure(executable, error))?;
    let value = output.stdout.trim();
    Ok((!value.is_empty() && Path::new(value).is_absolute()).then(|| value.to_owned()))
}

/// A private GOPATH, the build cache the runner gives the extractor, the user's
/// module cache (resolved later unless granted), `GOTOOLCHAIN=local` so Go never
/// downloads another toolchain, and any of GOCACHE, GOPATH, GOMODCACHE,
/// GOTOOLCHAIN and GOFLAGS the definition grants through `execution.environment`
/// (the runner's `GOCACHE` replaces a granted one).
fn go_environment(d: &Value, cx: &Context, scratch: &Path, executable: &str) -> Result<BTreeMap<String, String>> {
    let mut env = BTreeMap::from([
        ("GOPATH".into(), scratch.join("gopath").to_string_lossy().into_owned()),
        ("GOTOOLCHAIN".into(), "local".into()),
    ]);
    let names = d["execution"]
        .get("environment")
        .map(|v| strings(v, "execution.environment"))
        .transpose()?
        .unwrap_or_default();
    let granted = cx.environment(&names);
    for name in ["GOCACHE", "GOPATH", "GOMODCACHE", "GOTOOLCHAIN"] {
        if let Some(value) = granted.get(name) {
            env.insert(name.into(), value.clone());
        }
    }
    if let Some(flags) = granted.get("GOFLAGS") {
        env.insert("GOFLAGS".into(), flags.clone());
    }
    if Path::new(executable).is_absolute() {
        let path = cx.environment(&[]).get("PATH").cloned().unwrap_or_default();
        let delimiter = if cfg!(windows) { ';' } else { ':' };
        env.insert(
            "PATH".into(),
            format!("{}{delimiter}{path}", Path::new(executable).parent().unwrap().display()),
        );
    }
    Ok(env)
}

/// Major and minor version from `go env GOVERSION` (`go1.24.3`, `go1.25rc1`,
/// `devel go1.26-abcdef ...`); `None` when unrecognized.
pub(crate) fn go_version(output: &str) -> Option<(u64, u64)> {
    let version = output.trim().trim_start_matches("devel ").strip_prefix("go")?;
    let mut parts = version.splitn(3, '.');
    let major = parts.next()?.parse().ok()?;
    let minor: String = parts.next()?.chars().take_while(char::is_ascii_digit).collect();
    Some((major, minor.parse().ok()?))
}

#[cfg(test)]
mod tests;
