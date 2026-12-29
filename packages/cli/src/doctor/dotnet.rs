//! The .NET SDK a project's `global.json` pins, and whether the `dotnet` a .NET
//! extractor runs has an SDK it accepts: without one, every .NET extraction
//! fails with "A compatible .NET SDK was not found". And, for a project whose
//! build runs the application it builds (to generate an OpenAPI document),
//! whether it has the target framework's runtime, which a later SDK lacks.

use serde_json::Value;
use std::{
    cmp::Ordering,
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
};

pub(crate) mod msbuild;
mod nuget;
mod runtime;

pub(crate) use nuget::need as nuget_need;
pub(crate) use runtime::{checks_its_own_dotnet, reads_no_csharp, runtime_need};

/// The built-in extractors that run `dotnet`.
pub(crate) const BUILTINS: [&str; 4] = ["dotnet-di", "dotnet-public-api", "efcore-schema", "nuget-dependencies"];

/// An SDK version, `major.minor.<feature band><patch>[-prerelease]` (`10.0.104` is band 1, patch 4).
#[derive(Clone, Debug, PartialEq, Eq)]
struct Version {
    major: u64,
    minor: u64,
    patch: u64,
    /// Dot-separated prerelease identifiers, numeric ones as numbers; empty for a release.
    prerelease: Vec<Result<u64, String>>,
}

impl Version {
    fn parse(text: &str) -> Option<Self> {
        let (numbers, prerelease) = text.trim().split_once('-').map_or((text.trim(), None), |(n, p)| (n, Some(p)));
        let numbers = numbers.split_once('+').map_or(numbers, |(numbers, _)| numbers);
        let mut parts = numbers.split('.').map(|part| part.parse::<u64>().ok());
        let (major, minor, patch) = (parts.next()??, parts.next()??, parts.next()??);
        if parts.next().is_some() {
            return None;
        }
        let prerelease = prerelease
            .map(|text| text.split_once('+').map_or(text, |(text, _)| text))
            .into_iter()
            .flat_map(|text| text.split('.'))
            .map(|part| part.parse::<u64>().map_err(|_| part.to_owned()))
            .collect();
        Some(Self {
            major,
            minor,
            patch,
            prerelease,
        })
    }

    fn band(&self) -> u64 {
        self.patch / 100
    }
}

impl Ord for Version {
    /// SemVer precedence: a release after its prereleases, numeric identifiers before others.
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (self.prerelease.is_empty(), other.prerelease.is_empty()) {
                (true, true) => Ordering::Equal,
                (true, false) => Ordering::Greater,
                (false, true) => Ordering::Less,
                (false, false) => self.prerelease.cmp(&other.prerelease),
            })
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// The `sdk` a `global.json` pins.
#[derive(Debug)]
struct Pin {
    file: PathBuf,
    version: Version,
    written: String,
    roll_forward: String,
    allow_prerelease: bool,
    /// `sdk.paths`, where the resolver looks for SDKs instead of beside `dotnet` (`$host$`).
    paths: Option<Vec<String>>,
}

impl Pin {
    /// The nearest `global.json` at or above `directory`, as the SDK resolver finds it, when it pins a version with a
    /// roll-forward policy this understands.
    fn find(directory: &Path) -> Option<Self> {
        let file = directory
            .ancestors()
            .map(|directory| directory.join("global.json"))
            .find(|file| file.is_file())?;
        let text = std::fs::read_to_string(&file).ok()?;
        Self::read(file, &crate::explore::jsonc(&text)?)
    }

    fn read(file: PathBuf, json: &Value) -> Option<Self> {
        let sdk = &json["sdk"];
        let written = sdk["version"].as_str()?.to_owned();
        // Without a policy, a pinned version rolls forward to later patches only.
        let roll_forward = sdk["rollForward"].as_str().unwrap_or("patch").to_owned();
        let known = [
            "disable",
            "patch",
            "latestPatch",
            "feature",
            "latestFeature",
            "minor",
            "latestMinor",
            "major",
            "latestMajor",
        ];
        if !known.contains(&roll_forward.as_str()) {
            return None;
        }
        let paths = sdk["paths"]
            .as_array()
            .map(|paths| paths.iter().filter_map(Value::as_str).map(str::to_owned).collect());
        Some(Self {
            file,
            version: Version::parse(&written)?,
            written,
            roll_forward,
            // Outside Visual Studio, the resolver considers prereleases unless told not to.
            allow_prerelease: sdk["allowPrerelease"].as_bool().unwrap_or(true),
            paths,
        })
    }

    /// Whether the resolver would choose the installed SDK `version`.
    fn accepts(&self, version: &Version) -> bool {
        let wanted = &self.version;
        if !self.allow_prerelease && !version.prerelease.is_empty() {
            return false;
        }
        let same = match self.roll_forward.as_str() {
            "disable" => return version == wanted,
            "patch" | "latestPatch" => version.major == wanted.major && version.minor == wanted.minor && version.band() == wanted.band(),
            "feature" | "latestFeature" => version.major == wanted.major && version.minor == wanted.minor,
            "minor" | "latestMinor" => version.major == wanted.major,
            _ => true,
        };
        same && version >= wanted
    }

    /// The SDKs the policy accepts, in words.
    fn accepted(&self) -> String {
        let Version { major, minor, .. } = self.version;
        let written = &self.written;
        match self.roll_forward.as_str() {
            "disable" => format!("exactly {written}"),
            "patch" | "latestPatch" => format!("{written} or a later {major}.{minor}.{}xx patch", self.version.band()),
            "feature" | "latestFeature" => format!("{written} or a later {major}.{minor} SDK"),
            "minor" | "latestMinor" => format!("{written} or a later {major}.x SDK"),
            _ => format!("{written} or later"),
        }
    }
}

/// The SDK versions `dotnet --list-sdks` reports, or `None` when it can't tell: it fails or runs past a few seconds.
/// The host lists every installed SDK, whatever `global.json` says.
fn listed(dotnet: &Path, root: &Path) -> Option<Vec<String>> {
    Some(sdks(&host_list(dotnet, "--list-sdks", root)?))
}

/// What `dotnet <flag>` prints, or `None` when it fails or runs past a few seconds. Remembered for the life of the
/// process.
fn host_list(dotnet: &Path, flag: &'static str, root: &Path) -> Option<String> {
    type Found = Mutex<HashMap<(PathBuf, &'static str), Option<String>>>;
    static FOUND: OnceLock<Found> = OnceLock::new();
    let key = (dotnet.to_owned(), flag);
    if let Some(found) = FOUND.get_or_init(Found::default).lock().expect("SDK lock").get(&key) {
        return found.clone();
    }
    let found = run_host(dotnet, flag, root);
    FOUND
        .get_or_init(Found::default)
        .lock()
        .expect("SDK lock")
        .insert(key, found.clone());
    found
}

/// What `dotnet <flag>` prints, asked in the temporary directory, with a `PATH` without the checkout at `root` or a
/// relative directory ([`crate::runtime::probe_path`]); `None` for a batch-file `dotnet`, which doctor never runs
/// ([`super::lookup::asked`]), or one that wouldn't start as named outside the checkout.
fn run_host(dotnet: &Path, flag: &str, root: &Path) -> Option<String> {
    // Only the file that starts as named, outside the checkout ([`crate::runtime::admissible`]), whoever found it: the
    // aspire-app-model check's `dotnet` comes from another resolver.
    if !crate::runtime::admissible(dotnet, &[root]) {
        return None;
    }
    let environment: std::collections::BTreeMap<String, String> = ["PATH", "SystemRoot"]
        .into_iter()
        .filter_map(|name| Some((name.to_owned(), std::env::var(name).ok()?)))
        .collect();
    // Away from any checkout, so no global.json is in the way: in a fresh directory outside it, or not at all.
    let away = crate::runtime::probe_directory(&[root])?;
    // What it runs by a bare name is never found in the checkout, a relative directory or where it runs.
    let searched = crate::runtime::probe_path(&environment, &[root, away.path()]);
    super::lookup::asked(
        Command::new(dotnet)
            .arg(flag)
            .current_dir(away.path())
            .env_clear()
            .envs(environment)
            .envs(searched)
            .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
            .env("DOTNET_NOLOGO", "1"),
    )
}

/// `dotnet --list-sdks` output, one `10.0.100 [/usr/share/dotnet/sdk]` per SDK: the versions.
fn sdks(output: &str) -> Vec<String> {
    output
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter(|version| Version::parse(version).is_some())
        .map(str::to_owned)
        .collect()
}

/// The SDK versions installed in `directory/sdk`, for `sdk.paths`.
fn installed_in(directory: &Path) -> Vec<String> {
    std::fs::read_dir(directory.join("sdk"))
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|version| Version::parse(version).is_some())
        .collect()
}

/// Why the SDK resolver would find none of the installed SDKs (`host`: `dotnet --list-sdks`) that `pin` accepts, or
/// `None` when one is there. `host` is `None` when it couldn't be listed. `shown` names the `global.json`.
fn unmet(pin: &Pin, shown: &str, dotnet: &str, host: impl Fn() -> Option<Vec<String>>) -> Option<String> {
    let directory = pin.file.parent().unwrap_or(Path::new(""));
    let mut installed = Vec::new();
    for path in pin.paths.clone().unwrap_or_else(|| vec!["$host$".to_owned()]) {
        if path == "$host$" {
            installed.extend(host()?);
        } else {
            installed.extend(installed_in(&directory.join(path)));
        }
    }
    if installed
        .iter()
        .filter_map(|version| Version::parse(version))
        .any(|version| pin.accepts(&version))
    {
        return None;
    }
    let has = if installed.is_empty() {
        "no SDK".to_owned()
    } else {
        format!("only {}", installed.join(", "))
    };
    Some(format!(
        "{shown} pins .NET SDK {} (rollForward {}: {}), but {dotnet} has {has}, so .NET extraction fails with \"A compatible .NET SDK was not found\": install an SDK it accepts, or change global.json",
        pin.written,
        pin.roll_forward,
        pin.accepted()
    ))
}

/// What the .NET built-in `definition` of the project at `project`, in the checkout at `root`, needs installed and
/// doesn't have: the `dotnet` it runs (`inputs.dotnet`, else `dotnet` on `PATH`) and, when it builds or restores, an
/// SDK that each `global.json` those commands resolve accepts. `None` when it has them, when it runs no `dotnet` (it
/// reads a snapshot or restored assets), or when telling would mean running the checkout's own `dotnet`. An extractor
/// command that runs `dotnet` may need only its runtime, and doctor already looks for its program.
pub(crate) fn need(root: &Path, project: &Path, definition: &Value) -> Option<String> {
    let id = definition["extractor"].as_str()?;
    if !BUILTINS.contains(&id) || !crate::extractors::requires_trust(definition) {
        return None;
    }
    let dotnet = match executable(root, &definition["inputs"])? {
        Ok(dotnet) => dotnet,
        Err(message) => return Some(message),
    };
    // Builds and restores run from the project's directory, and NuGet is asked from each project file's: the SDK
    // resolver starts from each.
    let directories: Vec<PathBuf> = std::iter::once(project.to_owned())
        .chain(
            built(id, &definition["inputs"])?
                .into_iter()
                .filter_map(|file| project.join(file).parent().map(Path::to_owned)),
        )
        .collect();
    let mut seen = std::collections::BTreeSet::new();
    directories
        .iter()
        .filter_map(|directory| Pin::find(directory))
        .filter(|pin| seen.insert(pin.file.clone()))
        .find_map(|pin| {
            let shown = pin.file.strip_prefix(project).unwrap_or(&pin.file).display().to_string();
            unmet(&pin, &shown, &dotnet.display().to_string(), || listed(&dotnet, root))
        })
}

/// The project files the built-in `id` builds or restores with the SDK, given `inputs`; `None` when it runs only the
/// prebuilt helper on the runtime (an EF Core or DI composition read from `inputs.assembly`).
fn built(id: &str, inputs: &Value) -> Option<Vec<String>> {
    let named = |name: &str| -> Vec<String> {
        match &inputs[name] {
            Value::String(file) => vec![file.clone()],
            Value::Array(files) => files.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
            _ => Vec::new(),
        }
    };
    match id {
        "nuget-dependencies" => Some(named("projects")),
        _ => inputs.get("project").is_some().then(|| named("project")),
    }
}

/// The `dotnet` that `inputs` names, or why it isn't there; `None` for the checkout's own, however it is reached (a
/// relative path, an absolute one, a `PATH` entry or a link into the checkout): doctor runs no repository code.
fn executable(root: &Path, inputs: &Value) -> Option<Result<PathBuf, String>> {
    let configured = inputs["dotnet"].as_str().unwrap_or("dotnet");
    let found = if configured.contains(['/', '\\']) {
        let path = Path::new(configured);
        if !path.is_absolute() {
            return None;
        }
        path.is_file()
            .then(|| path.to_owned())
            .ok_or_else(|| format!("inputs.dotnet names {configured}, which doesn't exist"))
    } else {
        // Found as the extractor starts it: on Windows, as an `.exe`, and never in the checkout or a relative directory.
        super::lookup::built_in_program(configured, &std::env::var_os("PATH")?, root).ok_or_else(|| {
            format!("{configured} isn't on PATH: .NET extractors build with the project's own .NET SDK, which Projections never installs")
        })
    };
    // Named or found, only the file that starts as it is, outside the checkout ([`crate::runtime::admissible`]): on
    // Windows, a path Rust would start `<path>.exe` for instead isn't probed.
    match &found {
        Ok(path) if !crate::runtime::admissible(path, &[root]) => None,
        _ => Some(found),
    }
}

#[cfg(test)]
mod tests {
    use super::{Pin, Version, sdks, unmet};
    use serde_json::json;

    fn pin(sdk: serde_json::Value) -> Pin {
        Pin::read("/repo/global.json".into(), &json!({ "sdk": sdk })).unwrap()
    }

    fn accepts(sdk: serde_json::Value, version: &str) -> bool {
        pin(sdk).accepts(&Version::parse(version).unwrap())
    }

    #[test]
    fn roll_forward_policies_accept_what_the_sdk_resolver_does() {
        // Without a policy, `patch`: later patches of the same feature band only.
        let default = json!({"version": "10.0.100"});
        assert!(accepts(default.clone(), "10.0.100"));
        assert!(accepts(default.clone(), "10.0.105"));
        assert!(!accepts(default.clone(), "10.0.200"));
        assert!(!accepts(default.clone(), "11.0.100"));
        assert!(!accepts(json!({"version": "10.0.104"}), "10.0.103"));
        let feature = json!({"version": "10.0.104", "rollForward": "latestFeature"});
        assert!(accepts(feature.clone(), "10.0.300"));
        assert!(!accepts(feature.clone(), "10.0.103"));
        assert!(!accepts(feature, "10.1.100"));
        let minor = json!({"version": "8.0.100", "rollForward": "minor"});
        assert!(accepts(minor.clone(), "8.1.100"));
        assert!(!accepts(minor, "9.0.100"));
        assert!(accepts(json!({"version": "8.0.100", "rollForward": "latestMajor"}), "11.0.100"));
        assert!(!accepts(json!({"version": "8.0.100", "rollForward": "latestMajor"}), "7.0.400"));
        assert!(!accepts(json!({"version": "8.0.302", "rollForward": "disable"}), "8.0.303"));
        // Prereleases come before their release, and only count when allowed.
        let preview = json!({"version": "10.0.100-rc.1.25451.107", "rollForward": "latestFeature"});
        assert!(accepts(preview.clone(), "10.0.100"));
        assert!(accepts(preview.clone(), "10.0.100-rc.2.25502.107"));
        assert!(!accepts(preview, "10.0.100-preview.7.25380.108"));
        assert!(!accepts(
            json!({"version": "10.0.100", "rollForward": "latestMajor", "allowPrerelease": false}),
            "11.0.100-preview.1.26104.118"
        ));
        // A version or policy the resolver would reject pins nothing this can judge.
        assert!(Pin::read("g".into(), &json!({"sdk": {"version": "10.0"}})).is_none());
        assert!(Pin::read("g".into(), &json!({"sdk": {"version": "10.0.100", "rollForward": "sideways"}})).is_none());
        assert!(Pin::read("g".into(), &json!({"sdk": {"allowPrerelease": false}})).is_none());
    }

    #[test]
    fn an_sdk_global_json_pins_that_isnt_installed_is_reported() {
        let listed = sdks("11.0.100 [/usr/share/dotnet/sdk]\n");
        assert_eq!(listed, ["11.0.100"]);
        let pinned = pin(json!({"version": "10.0.100", "rollForward": "latestFeature"}));
        let message = unmet(&pinned, "global.json", "/usr/bin/dotnet", || Some(listed.clone())).unwrap();
        assert!(
            message.contains(
                "pins .NET SDK 10.0.100 (rollForward latestFeature: 10.0.100 or a later 10.0 SDK), but /usr/bin/dotnet has only 11.0.100"
            ),
            "{message}"
        );
        assert_eq!(
            unmet(&pinned, "global.json", "dotnet", || Some(vec!["8.0.400".into(), "10.0.203".into()])),
            None
        );
        // Unable to list the SDKs, it says nothing rather than guessing.
        assert_eq!(unmet(&pinned, "global.json", "dotnet", || None), None);
    }

    #[test]
    fn the_nearest_global_json_pins_the_sdk_and_its_paths_hold_sdks() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("src/App");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(
            root.path().join("global.json"),
            "{\n  // as CI\n  \"sdk\": {\"version\": \"10.0.100\", \"rollForward\": \"latestFeature\", \"paths\": [\".dotnet\"],},\n}\n",
        )
        .unwrap();
        let found = Pin::find(&project).unwrap();
        assert_eq!(found.written, "10.0.100");
        // Only `.dotnet` is searched, not the host's SDKs.
        let host = || Some(vec!["10.0.100".to_owned()]);
        assert!(unmet(&found, "global.json", "dotnet", host).unwrap().contains("has no SDK"));
        std::fs::create_dir_all(root.path().join(".dotnet/sdk/10.0.102")).unwrap();
        assert_eq!(unmet(&found, "global.json", "dotnet", host), None);
        // A nearer global.json replaces it.
        std::fs::write(project.join("global.json"), r#"{"sdk": {"version": "9.0.100"}}"#).unwrap();
        assert_eq!(Pin::find(&project).unwrap().written, "9.0.100");
    }

    #[test]
    fn only_definitions_that_run_dotnet_need_an_sdk() {
        let root = tempfile::tempdir().unwrap();
        let checkout = root.path();
        std::fs::write(
            checkout.join("global.json"),
            r#"{"sdk": {"version": "1.0.100", "rollForward": "disable"}}"#,
        )
        .unwrap();
        let need = |definition: serde_json::Value| super::need(checkout, checkout, &definition);
        assert_eq!(
            need(json!({"extractor": "efcore-schema", "inputs": {"snapshot": "schema.json"}})),
            None
        );
        assert_eq!(need(json!({"extractor": "rails-schema"})), None);
        // A command's dotnet may run an application on the runtime alone; doctor checks its program elsewhere.
        assert_eq!(need(json!({"extractor": {"command": ["dotnet", "extractor.dll"]}})), None);
        // The checkout's own dotnet isn't run to ask, however it is named.
        std::fs::create_dir_all(checkout.join(".dotnet")).unwrap();
        std::fs::write(checkout.join(".dotnet/dotnet"), "").unwrap();
        for dotnet in ["./.dotnet/dotnet".to_owned(), checkout.join(".dotnet/dotnet").display().to_string()] {
            let own = json!({"extractor": "dotnet-public-api", "inputs": {"project": "App.csproj", "dotnet": dotnet}});
            assert_eq!(need(own), None);
        }
        let elsewhere = tempfile::tempdir().unwrap();
        let missing = elsewhere.path().join("dotnet").display().to_string();
        let absent = json!({"extractor": "dotnet-public-api", "inputs": {"project": "App.csproj", "dotnet": missing}});
        assert!(need(absent).unwrap().contains("doesn't exist"));
    }

    #[cfg(unix)]
    #[test]
    fn the_pins_the_sdk_commands_resolve_are_checked() {
        use std::os::unix::fs::PermissionsExt;
        let tools = tempfile::tempdir().unwrap();
        let dotnet = tools.path().join("dotnet");
        std::fs::write(&dotnet, "#!/bin/sh\necho '11.0.100 [/opt/dotnet/sdk]'\n").unwrap();
        std::fs::set_permissions(&dotnet, std::fs::Permissions::from_mode(0o755)).unwrap();
        let root = tempfile::tempdir().unwrap();
        let checkout = root.path();
        std::fs::create_dir_all(checkout.join("src/App")).unwrap();
        std::fs::write(checkout.join("global.json"), r#"{"sdk": {"version": "10.0.100"}}"#).unwrap();
        std::fs::write(checkout.join("src/App/global.json"), r#"{"sdk": {"version": "11.0.100"}}"#).unwrap();
        let need = |inputs: serde_json::Value| {
            let mut inputs = inputs;
            inputs["dotnet"] = json!(dotnet.display().to_string());
            super::need(checkout, checkout, &json!({"extractor": "efcore-schema", "inputs": inputs}))
        };
        // The build runs from the checkout, so its pin counts though the project's own is met.
        let missing = need(json!({"project": "src/App/App.csproj"})).unwrap();
        assert!(missing.starts_with("global.json pins .NET SDK 10.0.100"), "{missing}");
        // A composition read from a built assembly runs only the helper, on the runtime.
        assert_eq!(need(json!({"assembly": "bin/App.dll"})), None);
        std::fs::write(checkout.join("global.json"), r#"{"sdk": {"version": "11.0.100"}}"#).unwrap();
        assert_eq!(need(json!({"project": "src/App/App.csproj"})), None);
        // NuGet is asked from the project's directory too.
        std::fs::write(checkout.join("src/App/global.json"), r#"{"sdk": {"version": "9.0.100"}}"#).unwrap();
        let restore = json!({"extractor": "nuget-dependencies", "inputs": {"projects": ["src/App/App.csproj"], "dotnet": dotnet.display().to_string()}});
        let missing = super::need(checkout, checkout, &restore).unwrap();
        assert!(missing.starts_with("src/App/global.json pins .NET SDK 9.0.100"), "{missing}");
    }

    #[cfg(unix)]
    #[test]
    fn a_named_dotnet_is_asked_only_when_it_would_start_as_named_outside_the_checkout() {
        use std::os::unix::fs::PermissionsExt;
        let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let named = |dotnet: &std::path::Path| json!({"dotnet": dotnet.display().to_string()});
        let dotnet = machine.path().join("dotnet");
        std::fs::write(&dotnet, "").unwrap();
        std::fs::set_permissions(&dotnet, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(super::executable(checkout.path(), &named(&dotnet)), Some(Ok(dotnet.clone())));
        std::fs::set_permissions(&dotnet, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(super::executable(checkout.path(), &named(&dotnet)), None);
    }

    #[cfg(unix)]
    #[test]
    fn doctor_never_asks_a_dotnet_in_the_checkout_whoever_found_it() {
        use std::os::unix::fs::PermissionsExt;
        let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let ran = machine.path().join("ran.txt");
        let script = format!("#!/bin/sh\necho ran >> '{}'\necho '10.0.100 [/opt/dotnet/sdk]'\n", ran.display());
        let planted = checkout.path().join("dotnet");
        let installed = machine.path().join("dotnet");
        for dotnet in [&planted, &installed] {
            std::fs::write(dotnet, &script).unwrap();
            std::fs::set_permissions(dotnet, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        // As aspire-app-model's runtime check hands it a `dotnet` its own resolver found.
        assert_eq!(super::run_host(&planted, "--list-sdks", checkout.path()), None);
        assert!(!ran.exists(), "the checkout's dotnet ran");
        assert!(super::run_host(&installed, "--list-sdks", checkout.path()).is_some());
    }

    #[cfg(unix)]
    #[test]
    fn doctor_asks_dotnet_from_a_fresh_directory_of_its_own() {
        use std::os::unix::fs::PermissionsExt;
        let (checkout, machine) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        // It answers only from a probe's own fresh, empty directory, never the shared temporary directory.
        let script = "#!/bin/sh\ncase \"$(basename \"$PWD\")\" in projections-probe-*) [ -z \"$(ls -A)\" ] && echo '10.0.100 [/opt/dotnet/sdk]';; esac\n";
        let dotnet = machine.path().join("dotnet");
        std::fs::write(&dotnet, script).unwrap();
        std::fs::set_permissions(&dotnet, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            super::run_host(&dotnet, "--list-sdks", checkout.path()).as_deref().map(str::trim),
            Some("10.0.100 [/opt/dotnet/sdk]")
        );
    }
}
