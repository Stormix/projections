/// An absolute path to a fake `dotnet` on this platform.
const FAKE_DOTNET: &str = if cfg!(windows) {
    r"C:\dotnet\dotnet.exe"
} else {
    "/opt/dotnet/dotnet"
};

use super::*;
use projections_extractor_sdk::{Failure, Output, Scratch, testing};
use serde_json::json;
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::sync::{Arc, Mutex};

const CONTRACT: Contract = Contract {
    id: "dotnet-public-api",
    schema: "api/v0",
    composition: false,
    validate: |_| Ok(()),
};

type Environment = BTreeMap<String, String>;

/// Records argv instead of running tools; `assets` simulates an installed layout.
struct Fake {
    assets: Option<PathBuf>,
    missing: bool,
    runs: Arc<Mutex<Vec<Vec<String>>>>,
    environments: Arc<Mutex<Vec<Environment>>>,
    /// The variables the definition grants and this process received.
    user: Environment,
    /// What `dotnet nuget locals` reports when the repository configures a folder.
    repository_packages: Option<String>,
    /// What a failing `dotnet build` writes to stdout.
    failed_build: Option<String>,
    /// What a built-in's program writes to stderr when it fails.
    failed_helper: Option<String>,
    /// What a built-in's program writes to stdout when it fails: a failure report.
    failed_report: Option<String>,
}

impl Fake {
    fn new(assets: Option<PathBuf>, missing: bool) -> Self {
        Self {
            assets,
            missing,
            runs: Arc::default(),
            environments: Arc::default(),
            user: BTreeMap::new(),
            repository_packages: None,
            failed_build: None,
            failed_helper: None,
            failed_report: None,
        }
    }

    fn runs(&self) -> Vec<Vec<String>> {
        self.runs.lock().unwrap().clone()
    }

    fn environments(&self) -> Vec<Environment> {
        self.environments.lock().unwrap().clone()
    }

    /// A trusted context granting `user`, with this fake's helpers and tools.
    fn context(&self, root: &Path, mut definition: Value) -> Context {
        definition["execution"] = json!({"environment": self.user.keys().collect::<Vec<_>>()});
        let assets = self.assets.clone();
        let (runs, environments) = (self.runs.clone(), self.environments.clone());
        let missing = self.missing;
        let repository_packages = self.repository_packages.clone();
        let failed_build = self.failed_build.clone();
        let failed_helper = self.failed_helper.clone();
        let failed_report = self.failed_report.clone();
        testing::trusted(root, definition)
            .with_environment(self.user.clone())
            .with_helpers(move || Ok(assets.clone()))
            .with_tools(move |call| {
                let (argv, environment) = (call.argv, call.environment);
                runs.lock().unwrap().push(argv.to_vec());
                environments.lock().unwrap().push(environment.clone());
                if missing {
                    return Err(
                        anyhow::Error::new(std::io::Error::from(ErrorKind::NotFound)).context(format!("Could not start {}", argv[0]))
                    );
                }
                let stdout = match argv.get(1).map(String::as_str) {
                    Some("nuget") => format!(
                        "global-packages: {}/\n",
                        repository_packages.clone().unwrap_or_else(|| {
                            Path::new(&environment["DOTNET_CLI_HOME"])
                                .join(".nuget/packages")
                                .to_string_lossy()
                                .into_owned()
                        })
                    ),
                    Some("build") if failed_build.is_some() => {
                        return Err(Failure {
                            message: format!("{} exited with exit code 1", argv[0]),
                            stdout: failed_build.clone().unwrap().into_bytes(),
                            stderr: Vec::new(),
                        }
                        .into());
                    }
                    Some("build") => "Build succeeded.".into(),
                    _ if failed_helper.is_some() => {
                        return Err(Failure {
                            message: format!("{} exited with exit code 1", argv[0]),
                            stdout: failed_report.clone().unwrap_or_default().into_bytes(),
                            stderr: failed_helper.clone().unwrap().into_bytes(),
                        }
                        .into());
                    }
                    _ => r#"{"protocolVersion":0,"schema":"api/v0","entities":[],"relationships":[],"metadata":{}}"#.into(),
                };
                Ok(Output {
                    stdout,
                    stderr: String::new(),
                })
            })
    }
}

struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str) -> Self {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../target/dotnet-support-unit-tests")
            .join(format!("{name}-{}-{}", std::process::id(), {
                static SEQUENCE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
                SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            }));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("repository")).unwrap();
        fs::write(root.join("repository/App.csproj"), "<Project />").unwrap();
        Self(root)
    }
    /// Builds the project with the packages folders [`Dotnet::use_packages`] chooses for it, as `nuget-dependencies`
    /// restores a project, its failures reported as the requirements they say.
    fn restore(&self, fake: &Fake) -> Result<String> {
        let root = self.0.join("repository");
        let definition = json!({"id":"deps","extractor":"nuget-dependencies","inputs":{"dotnet":FAKE_DOTNET}});
        let cx = fake.context(&root, definition);
        let scratch = Scratch::temporary("dotnet")?;
        let mut dotnet = Dotnet::new(&cx, &scratch.0)?;
        dotnet
            .use_packages(&cx, &root, &scratch.0)
            .and_then(|()| dotnet.run(&cx, &root, vec!["build".into(), "App.csproj".into()], None))
            .map_err(reported)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn installed(name: &str) -> Fixture {
    let fixture = Fixture::new(name);
    let helper = fixture.0.join("collectors/helpers/dotnet");
    fs::create_dir_all(&helper).unwrap();
    fs::write(helper.join(HELPER), "").unwrap();
    fixture
}

#[test]
fn every_dotnet_command_turns_off_the_sdks_first_run_changes_to_the_machine() {
    let fixture = installed("first-run");
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    // A definition granting the variables, in any spelling Windows treats as theirs, doesn't turn the changes back on.
    fake.user = FIRST_RUN
        .iter()
        .flat_map(|(name, _)| [name.to_string(), name.to_lowercase()])
        .map(|name| (name, "1".to_owned()))
        .collect();
    fixture.restore(&fake).unwrap();
    let (runs, environments) = (fake.runs(), fake.environments());
    let commands = runs.iter().map(|argv| argv[1].as_str()).collect::<Vec<_>>();
    assert_eq!(commands, ["nuget", "build"], "{runs:?}");
    for (argv, environment) in runs.iter().zip(&environments) {
        for (name, value) in FIRST_RUN {
            let spellings = environment
                .iter()
                .filter(|(key, _)| key.eq_ignore_ascii_case(name))
                .collect::<Vec<_>>();
            assert_eq!(spellings.len(), 2, "{name} for {argv:?}");
            assert!(spellings.iter().all(|(_, set)| *set == value), "{spellings:?} for {argv:?}");
        }
    }
}

#[test]
fn composition_needs_only_the_project_and_pairs_factory_inputs() {
    const COMPOSITION_CONTRACT: Contract = Contract {
        id: "dotnet-di",
        // The fake program's output's schema; only the inputs are under test.
        schema: "api/v0",
        composition: true,
        validate: |_| Ok(()),
    };
    let fixture = with_programs("composition", "Projections.Program.dll");
    let fake = Fake::new(Some(fixture.0.join("collectors")), false);
    let run = |inputs: Value| {
        let definition = json!({"id":"services","extractor":"dotnet-di","inputs":inputs});
        program(
            &fake.context(&fixture.0.join("repository"), definition),
            &COMPOSITION_CONTRACT,
            "Projections.Program.dll",
        )
    };
    run(json!({"project":"App.csproj","dotnet":FAKE_DOTNET})).unwrap();
    let error = format!(
        "{:#}",
        run(json!({"project":"App.csproj","factoryType":"App.Adapter"})).unwrap_err()
    );
    assert!(error.contains("together, or neither"), "{error}");
    let error = format!(
        "{:#}",
        run(json!({"factoryType":"App.Adapter","factoryMethod":"Services"})).unwrap_err()
    );
    assert!(error.contains("inputs.assembly"), "{error}");
}

/// The build's NUGET_PACKAGES, if any, and whether NuGet was asked about the repository.
fn restore_packages(user: &[(&str, &str)], repository: Option<&str>) -> (Option<String>, bool) {
    let fixture = installed("packages");
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    fake.user = user.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect();
    fake.repository_packages = repository.map(str::to_owned);
    fixture.restore(&fake).unwrap();
    let runs = fake.runs();
    let environments = fake.environments();
    let build = runs.iter().position(|argv| argv[1] == "build").unwrap();
    assert_eq!(
        environments[build].get("HOME").map(String::as_str),
        user.iter().find(|(name, _)| *name == "HOME").map(|(_, value)| *value),
        "HOME reaches the build only as granted"
    );
    (
        environments[build].get("NUGET_PACKAGES").cloned(),
        runs.iter().any(|argv| argv[1] == "nuget"),
    )
}

#[test]
fn application_restores_reuse_the_users_nuget_packages_folder() {
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let users = Path::new("/users/me")
        .join(".nuget")
        .join("packages")
        .to_string_lossy()
        .into_owned();
    assert_eq!(restore_packages(&[(home, "/users/me")], None), (Some(users.clone()), true));
    assert_eq!(
        restore_packages(&[(home, "/users/me"), ("DOTNET_CLI_HOME", "/cli")], None),
        (
            Some(Path::new("/cli").join(".nuget").join("packages").to_string_lossy().into_owned()),
            true
        )
    );
    // An empty NUGET_PACKAGES, granted or not, names no folder.
    assert_eq!(
        restore_packages(&[(home, "/users/me"), ("NUGET_PACKAGES", "")], None),
        (Some(users.clone()), true)
    );
    let (isolated, _) = restore_packages(&[], None);
    assert!(isolated.unwrap().contains(".projections-dotnet-"));
}

#[test]
fn the_repositorys_nuget_configuration_wins_over_the_users_folder() {
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    // nuget.config sets globalPackagesFolder: NuGet chooses, so nothing is set.
    assert_eq!(restore_packages(&[(home, "/users/me")], Some("/repository/packages")), (None, true));
    // An explicit NUGET_PACKAGES overrides configuration, as in NuGet itself.
    assert_eq!(
        restore_packages(
            &[(home, "/users/me"), ("NUGET_PACKAGES", "/ci/nuget")],
            Some("/repository/packages")
        ),
        (Some("/ci/nuget".into()), false)
    );
}

#[test]
fn concurrent_extractions_share_nugets_locks() {
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let scratch = |user: &[(&str, &str)]| {
        let fixture = installed("scratch");
        let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
        fake.user = user.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect();
        fixture.restore(&fake).unwrap();
        let environments = fake.environments();
        // The restores share one scratch folder; commands before them (the configuration probe) take no locks.
        let mut scratch: Vec<_> = environments.iter().filter_map(|env| env.get("NUGET_SCRATCH").cloned()).collect();
        scratch.dedup();
        assert!(scratch.len() <= 1, "{scratch:?}");
        scratch.pop()
    };
    // NuGet's default scratch (and so its lock folder) is under each extraction's
    // private temporary directory or CLI home; this one is inside the packages
    // folder, so it is the same for every extraction using that folder.
    let users = Path::new("/users/me").join(".nuget").join("packages").join(".projections-scratch");
    assert_eq!(scratch(&[(home, "/users/me")]), Some(users.to_string_lossy().into_owned()));
    assert_eq!(
        scratch(&[(home, "/users/me"), ("NUGET_SCRATCH", "/ci/scratch")]),
        Some("/ci/scratch".into()),
        "a granted scratch folder wins"
    );
    // One packages folder has one lock folder, with a home or without.
    let ci = Some(Path::new("/ci/nuget").join(".projections-scratch").to_string_lossy().into_owned());
    assert_eq!(scratch(&[("NUGET_PACKAGES", "/ci/nuget")]), ci);
    assert_eq!(scratch(&[(home, "/users/me"), ("NUGET_PACKAGES", "/ci/nuget")]), ci);
    // Without either, packages are private, so there are no locks to share.
    assert_eq!(scratch(&[]), None);
}

#[test]
fn a_failure_is_told_by_its_first_error_even_past_the_end_its_message_keeps() {
    let output = format!(
        "/r/App.csproj : error NU1101: Unable to find package First.\n{}/r/App.csproj : error NU1102: Unable to find package Later.\n",
        "  Determining projects to restore...\n".repeat(200)
    );
    let error: anyhow::Error = Failure {
        message: "dotnet exited with exit code 1: [earlier output omitted]\n/r/App.csproj : error NU1102: Unable to find package Later."
            .into(),
        stdout: output.into_bytes(),
        stderr: Vec::new(),
    }
    .into();
    assert_eq!(
        reported_errors(&error),
        ["NU1101: Unable to find package First.", "NU1102: Unable to find package Later."]
    );
}

#[test]
fn an_error_with_an_applications_own_code_is_an_error() {
    let error: anyhow::Error = Failure {
        message: "dotnet exited with exit code 1".into(),
        stdout: b"/r/App.csproj : error MissingVersion: Example has no version. [/r/App.csproj]\n\
                  /r/App.csproj : error ERR_CONFIG: The configuration is broken. [/r/App.csproj]\n"
            .to_vec(),
        stderr: Vec::new(),
    }
    .into();
    assert_eq!(
        reported_errors(&error),
        [
            "MissingVersion: Example has no version.",
            "ERR_CONFIG: The configuration is broken."
        ]
    );
}

#[test]
fn a_warning_that_says_error_is_no_error() {
    let failed = |stdout: &str| -> anyhow::Error {
        Failure {
            message: "dotnet exited with exit code 1".into(),
            stdout: stdout.as_bytes().to_vec(),
            stderr: Vec::new(),
        }
        .into()
    };
    // The first error, not a warning before it that mentions one.
    let error = failed(
        "/r/App.csproj : warning NU1801: An error occurred while retrieving package metadata for 'Example'.\n\
         /r/App.csproj : error NU1101: Unable to find package Example. [/r/App.csproj]\n",
    );
    assert_eq!(reported_errors(&error), ["NU1101: Unable to find package Example."]);
    // A warning quoting NETSDK1100 isn't the SDK refusing the project.
    let error = failed(
        "/r/App.csproj : warning MSB3277: error NETSDK1100: To build a project targeting Windows, set it.\n\
         /r/Program.cs(1,1): error CS0103: The name 'x' does not exist in the current context [/r/App.csproj]\n",
    );
    assert_eq!(
        reported_errors(&error),
        ["CS0103: The name 'x' does not exist in the current context"]
    );
}

#[test]
fn each_project_a_dotnet_restores_chooses_its_own_packages_and_locks() {
    // One `Dotnet` restores several projects (nuget-dependencies): `configured` sets globalPackagesFolder in its
    // nuget.config, `plain` doesn't. NuGet's NUGET_PACKAGES, as in NuGet itself, overrides any configuration.
    let fixture = Fixture::new("projects");
    let root = fixture.0.join("repository");
    let (configured, plain) = (root.join("configured"), root.join("plain"));
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let definition = json!({"id":"deps","extractor":"nuget-dependencies","execution":{"environment":[home]}});
    let probe = configured.clone();
    let cx = testing::trusted(&root, definition)
        .with_environment(BTreeMap::from([(home.to_owned(), "/users/me".to_owned())]))
        .with_tools(move |call| {
            let packages = match call.environment.get("NUGET_PACKAGES") {
                Some(packages) => packages.clone(),
                None if call.cwd == probe.as_path() => "/repository/packages".into(),
                None => Path::new(&call.environment["DOTNET_CLI_HOME"])
                    .join(".nuget/packages")
                    .to_string_lossy()
                    .into_owned(),
            };
            Ok(Output {
                stdout: format!("global-packages: {packages}/\n"),
                stderr: String::new(),
            })
        });
    let scratch = fixture.0.join("scratch");
    let mut dotnet = Dotnet::new(&cx, &scratch).unwrap();
    let users = Path::new("/users/me").join(".nuget").join("packages");
    let chosen = |dotnet: &Dotnet| (dotnet.env.get("NUGET_PACKAGES").cloned(), dotnet.env.get("NUGET_SCRATCH").cloned());
    let in_users = (
        Some(users.to_string_lossy().into_owned()),
        Some(users.join(toolchain::SCRATCH).to_string_lossy().into_owned()),
    );
    let in_configured = (
        None,
        Some(
            Path::new("/repository/packages/")
                .join(toolchain::SCRATCH)
                .to_string_lossy()
                .into_owned(),
        ),
    );

    dotnet.use_packages(&cx, &plain, &scratch).unwrap();
    assert_eq!(chosen(&dotnet), in_users);
    // The first project's NUGET_PACKAGES doesn't hide this one's configuration.
    dotnet.use_packages(&cx, &configured, &scratch).unwrap();
    assert_eq!(chosen(&dotnet), in_configured);
    // Nor does its scratch folder lock this one's folder.
    dotnet.use_packages(&cx, &plain, &scratch).unwrap();
    assert_eq!(chosen(&dotnet), in_users);
}

#[test]
fn a_reported_packages_folder_at_a_root_keeps_its_separator() {
    // `/` isn't an empty, relative path, nor `D:\` a drive-relative one: the folders inside a root stay inside it.
    for root in ["/", r"D:\"] {
        assert_eq!(
            toolchain::reported_folder(&format!("info : ignored\nglobal-packages: {root}\n")),
            Some(PathBuf::from(root))
        );
    }
    assert_eq!(toolchain::reported_folder("nothing to report\n"), None);
}

#[cfg(unix)]
#[test]
fn without_shared_locks_the_http_cache_stays_nugets_own() {
    use std::os::unix::fs::PermissionsExt;
    // Only the lock folder can't be written: restores sharing the HTTP cache would write it under locks of their own.
    let fixture = installed("unshared-locks");
    let packages = fixture.0.join("packages");
    let locks = packages.join(toolchain::SCRATCH);
    fs::create_dir_all(&locks).unwrap();
    fs::set_permissions(&locks, fs::Permissions::from_mode(0o555)).unwrap();
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    fake.user = BTreeMap::from([("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned())]);
    let collected = fixture.restore(&fake);
    fs::set_permissions(&locks, fs::Permissions::from_mode(0o755)).unwrap();
    collected.unwrap();
    let runs = fake.runs();
    let build = &fake.environments()[runs.iter().position(|argv| argv[1] == "build").unwrap()];
    assert_eq!(build.get("NUGET_SCRATCH"), None);
    assert_eq!(build.get("NUGET_HTTP_CACHE_PATH"), None);
}

#[cfg(unix)]
#[test]
fn a_read_only_packages_folder_leaves_nugets_locks_and_http_cache_to_it() {
    use std::os::unix::fs::PermissionsExt;
    // A cache prepared beforehand and mounted read-only can't hold lock files or an HTTP cache, even when an earlier
    // extraction made their folders.
    let fixture = installed("read-only-packages");
    let packages = fixture.0.join("read-only-packages");
    let folders = [
        packages.join(toolchain::SCRATCH),
        packages.join(toolchain::HTTP_CACHE),
        packages.clone(),
    ];
    for folder in &folders {
        fs::create_dir_all(folder).unwrap();
        fs::set_permissions(folder, fs::Permissions::from_mode(0o555)).unwrap();
    }
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    fake.user = BTreeMap::from([("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned())]);
    let collected = fixture.restore(&fake);
    for folder in folders.iter().rev() {
        fs::set_permissions(folder, fs::Permissions::from_mode(0o755)).unwrap();
    }
    collected.unwrap();
    let runs = fake.runs();
    let build = &fake.environments()[runs.iter().position(|argv| argv[1] == "build").unwrap()];
    assert_eq!(build.get("NUGET_SCRATCH"), None);
    assert_eq!(build.get("NUGET_HTTP_CACHE_PATH"), None);
    assert_eq!(build.get("NUGET_PACKAGES"), Some(&packages.to_string_lossy().into_owned()));
}

#[cfg(unix)]
#[test]
fn only_the_folders_extraction_chooses_are_tried() {
    use std::os::unix::fs::PermissionsExt;
    // The HTTP cache is granted elsewhere, so a read-only `.projections-http-cache` doesn't cost the shared locks.
    let fixture = installed("granted-http-cache");
    let packages = fixture.0.join("packages");
    let unused = packages.join(toolchain::HTTP_CACHE);
    fs::create_dir_all(&unused).unwrap();
    fs::set_permissions(&unused, fs::Permissions::from_mode(0o555)).unwrap();
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    fake.user = BTreeMap::from([
        ("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned()),
        ("NUGET_HTTP_CACHE_PATH".to_owned(), "/ci/http".to_owned()),
    ]);
    let collected = fixture.restore(&fake);
    fs::set_permissions(&unused, fs::Permissions::from_mode(0o755)).unwrap();
    collected.unwrap();
    let runs = fake.runs();
    let build = &fake.environments()[runs.iter().position(|argv| argv[1] == "build").unwrap()];
    assert_eq!(
        build.get("NUGET_SCRATCH"),
        Some(&packages.join(toolchain::SCRATCH).to_string_lossy().into_owned())
    );
}

#[test]
fn nugets_http_cache_goes_with_the_packages_folder() {
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let cache = |user: &[(&str, &str)]| {
        let fixture = installed("http-cache");
        let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
        fake.user = user.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect();
        fixture.restore(&fake).unwrap();
        let runs = fake.runs();
        let build = runs.iter().position(|argv| argv[1] == "build").unwrap();
        fake.environments()[build].get("NUGET_HTTP_CACHE_PATH").cloned()
    };
    // Its locks are the packages folder's, so it is too: by default it is the user's own on Windows.
    let users = Path::new("/users/me").join(".nuget").join("packages").join(toolchain::HTTP_CACHE);
    assert_eq!(cache(&[(home, "/users/me")]), Some(users.to_string_lossy().into_owned()));
    let ci = Path::new("/ci/nuget").join(toolchain::HTTP_CACHE);
    assert_eq!(cache(&[("NUGET_PACKAGES", "/ci/nuget")]), Some(ci.to_string_lossy().into_owned()));
    // A granted one applies as it is.
    assert_eq!(
        cache(&[(home, "/users/me"), ("NUGET_HTTP_CACHE_PATH", "/ci/http")]),
        Some("/ci/http".into())
    );
}

#[test]
fn distribution_without_the_prebuilt_helper_fails_explicitly() {
    let fixture = Fixture::new("incomplete");
    fs::create_dir_all(fixture.0.join("collectors/helpers")).unwrap();
    let fake = Fake::new(Some(fixture.0.join("collectors")), false);
    let error = format!("{:#}", fixture.program(&fake).unwrap_err());
    assert!(error.contains("built without the prebuilt .NET helper"), "{error}");
    assert!(fake.runs().is_empty());
}

#[test]
fn missing_dotnet_reports_the_runtime_requirement() {
    let fixture = Fixture::new("missing");
    let fake = Fake::new(None, true);
    let error = fixture.restore(&fake).unwrap_err();
    // The requirement is the shared summary; what couldn't be run is its first error, in the run's log.
    let failed = projections_extractor_sdk::Failed::summarized(&error, projections_extractor_sdk::Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "The repository's .NET SDK (8.0 or newer) can't be run: install it where extraction runs, or set inputs.dotnet to its executable"
    );
    let error = format!("{error:#}");
    assert!(
        error.contains(".NET extraction requires the repository's .NET SDK (8.0 or newer)"),
        "{error}"
    );
}

#[test]
fn a_missing_sdk_leads_with_the_version_global_json_requests() {
    // As `dotnet nuget` reports it, the SDK among the reasons a command couldn't load.
    let said = "dotnet exited with exit code 155: The command could not be loaded, possibly because:\n  * You intended to execute a .NET application:\n      The application 'nuget' does not exist or is not a managed .dll or .exe.\n  * You intended to execute a .NET SDK command:\n      A compatible .NET SDK was not found.\n\nRequested SDK version: 10.0.0\nglobal.json file: /tmp/x/global.json\n\nLearn about SDK resolution:\nhttps://aka.ms/dotnet/sdk-not-found\n";
    let error = toolchain::sdk_not_found(anyhow::anyhow!(said).context("Extractor tool dotnet failed"));
    assert!(
        error
            .to_string()
            .starts_with("A compatible .NET SDK was not found: the repository's global.json requests SDK 10.0.0."),
        "{error}"
    );
    assert!(
        format!("{error:#}").contains("The application 'nuget' does not exist"),
        "what dotnet said is kept"
    );
    let error = toolchain::sdk_not_found(anyhow::anyhow!("dotnet exited with exit code 1: error CS0246"));
    assert_eq!(error.to_string(), "dotnet exited with exit code 1: error CS0246");
}

#[test]
fn a_failed_build_says_its_errors_before_the_warnings_after_them() {
    let fixture = Fixture::new("errors");
    let mut fake = Fake::new(None, false);
    let error = |name: &str| {
        format!(
            "/r/src/Api/Handlers.cs(12,9): error CS0103: The name '{name}' does not exist in the current context [/r/src/Api/Api.csproj]\n"
        )
    };
    let warning = |index: usize| {
        format!(
            "/r/src/Api/Model{index}.cs(4,17): warning CA1822: Member 'Run' does not access instance data and can be marked as static [/r/src/Api/Api.csproj]\n"
        )
    };
    // As a large project's build fails: its errors early, then thousands of analyzer warnings and the summary.
    let mut output = String::from("  Determining projects to restore...\n");
    output.extend((0..300).map(|index| error(&format!("value{index}"))));
    output.extend((0..4000).map(warning));
    output.push_str("Build FAILED.\n");
    // MSBuild's summary repeats them.
    output.push_str(&error("value0"));
    fake.failed_build = Some(output);
    let failure = format!("{:#}", fixture.restore(&fake).unwrap_err());
    let said = failure.split_once("exited with exit code 1: ").unwrap().1;
    assert!(said.starts_with(error("value0").trim_end()), "{said}");
    assert!(said.contains("error CS0103: The name 'value1' does not exist"), "{said}");
    assert!(!said.contains("[earlier output omitted]"), "it fits whole: {said}");
    assert!(said.contains(" more errors, "), "{said}");
    assert!(said.contains(" warnings and 1 other line omitted]\n"), "{said}");
    // Then how the output ended.
    assert!(said.trim_end().ends_with("Build FAILED."), "{said}");
    assert!(said.len() < 3 * 1024, "{}", said.len());
}

/// The SDK's real first run, which a private CLI home starts every time, on the Windows machine that runs it.
#[cfg(windows)]
mod first_run_on_windows {
    use super::*;
    use std::process::Command;

    /// `text` as a NUL-terminated UTF-16 string.
    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// The user's persistent PATH as the registry holds it (HKCU\Environment): its type and unexpanded UTF-16 value.
    fn user_path() -> Option<(u32, Vec<u16>)> {
        use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
        use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegGetValueW};
        let (key, name) = (wide("Environment"), wide("Path"));
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let (mut kind, mut size) = (0, 0);
        // SAFETY: the names are NUL-terminated and outlive the call; a null buffer asks only for the size.
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                flags,
                &mut kind,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return None;
        }
        assert_eq!(status, ERROR_SUCCESS, "Could not read the user PATH's size");
        let mut value = vec![0u16; size as usize / 2];
        // SAFETY: `value` holds `size` bytes.
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                flags,
                &mut kind,
                value.as_mut_ptr().cast(),
                &mut size,
            )
        };
        assert_eq!(status, ERROR_SUCCESS, "Could not read the user PATH");
        value.truncate(size as usize / 2);
        Some((kind, value))
    }

    /// Puts back the user's PATH a failing run changed, so the machine running the test keeps it.
    fn restore(before: Option<&(u32, Vec<u16>)>) {
        use windows_sys::Win32::Foundation::ERROR_SUCCESS;
        use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RegDeleteKeyValueW, RegSetKeyValueW};
        let (key, name) = (wide("Environment"), wide("Path"));
        // SAFETY: the names are NUL-terminated, and `value` (with its NUL) is `value.len() * 2` bytes.
        let status = unsafe {
            match before {
                Some((kind, value)) => RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    key.as_ptr(),
                    name.as_ptr(),
                    *kind,
                    value.as_ptr().cast(),
                    u32::try_from(value.len() * 2).unwrap(),
                ),
                None => RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()),
            }
        };
        assert_eq!(status, ERROR_SUCCESS, "Could not restore the user PATH");
    }

    #[test]
    fn leaves_the_users_path_as_it_was() {
        if !Command::new("dotnet")
            .arg("--version")
            .output()
            .is_ok_and(|output| output.status.success())
        {
            assert!(std::env::var_os("CI").is_none(), "CI's Windows runners have a .NET SDK on PATH");
            return;
        }
        let fixture = Fixture::new("windows-first-run");
        let (root, scratch) = (fixture.0.join("repository"), fixture.0.join("scratch"));
        fs::create_dir(&scratch).unwrap();
        // What the runner gives an extractor, and how it runs its tools.
        let environment = ["PATH", "SystemRoot", "TEMP", "TMP"]
            .into_iter()
            .filter_map(|name| Some((name.to_owned(), std::env::var(name).ok()?)))
            .collect();
        let definition = json!({"id":"api","extractor":"dotnet-public-api","inputs":{"project":"App.csproj"}});
        let cx = testing::trusted(&root, definition)
            .with_environment(environment)
            .with_tools(|call| {
                projections_extractor_sdk::spawn_bounded(call.argv, call.cwd, call.stdin, call.environment, call.max_stdout)
            });
        let dotnet = Dotnet::new(&cx, &scratch).unwrap();
        let before = user_path();
        // A command extraction runs that needs nothing outside the runner's base environment: on Windows, NuGet's
        // `nuget locals` also needs the user's profile folders, which a definition grants.
        let ran = dotnet.run(&cx, &root, ["msbuild", "-version", "-nologo"].map(String::from).to_vec(), None);
        let after = user_path();
        if after != before {
            restore(before.as_ref());
        }
        ran.unwrap();
        // The SDK ran its first run in the private home, without the step that edits PATH.
        let sentinels = fs::read_dir(scratch.join("home/.dotnet"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert!(
            sentinels.iter().any(|name| name.ends_with(".dotnetFirstUseSentinel")),
            "{sentinels:?}"
        );
        assert!(!sentinels.iter().any(|name| name.ends_with(".toolpath.sentinel")), "{sentinels:?}");
        assert_eq!(after, before, "the extraction's dotnet changed the user's PATH");
    }
}

/// An installed layout with the helper and the built-ins' programs, `assembly` among them.
fn with_programs(name: &str, assembly: &str) -> Fixture {
    let fixture = installed(name);
    let programs = fixture.0.join("collectors/helpers/dotnet-programs");
    fs::create_dir_all(&programs).unwrap();
    fs::write(programs.join(assembly), "").unwrap();
    fixture
}

impl Fixture {
    fn program(&self, fake: &Fake) -> Result<Value> {
        let definition = json!({"id":"api","extractor":"dotnet-public-api",
                "inputs":{"project":"App.csproj","dotnet":FAKE_DOTNET}});
        program(
            &fake.context(&self.0.join("repository"), definition),
            &CONTRACT,
            "Projections.Program.dll",
        )
    }
}

#[test]
fn a_built_ins_program_runs_on_the_repositorys_dotnet_with_the_helper_this_projections_ships() {
    let fixture = with_programs("program", "Projections.Program.dll");
    let fake = Fake::new(Some(fixture.0.join("collectors")), false);
    let extraction = fixture.program(&fake).unwrap();
    assert_eq!(extraction["schema"], "api/v0");
    let runs = fake.runs();
    // As the runner joins it: the helpers' relative path onto the collectors directory, then the assembly.
    let program = fixture
        .0
        .join("collectors")
        .join("helpers/dotnet-programs")
        .join("Projections.Program.dll");
    // The program builds and runs the helper itself: here it is the only command.
    assert_eq!(
        runs,
        [[
            FAKE_DOTNET.to_owned(),
            "exec".to_owned(),
            "--roll-forward".to_owned(),
            "Major".to_owned(),
            program.to_string_lossy().into_owned()
        ]]
    );
    let helper = fixture.0.join("collectors").join("helpers/dotnet").join(HELPER);
    assert_eq!(fake.environments()[0][HELPER_VARIABLE], helper.to_string_lossy());
}

#[test]
fn a_dotnet_without_the_programs_runtime_is_told_the_requirement() {
    let fixture = with_programs("runtime", "Projections.Program.dll");
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    fake.failed_helper = Some(
        "You must install or update .NET to run this application.\n\nApp: /x/Projections.Program.dll\nFramework: 'Microsoft.NETCore.App', version '10.0.0' (arm64)\n"
            .into(),
    );
    let error = format!("{:#}", fixture.program(&fake).unwrap_err());
    assert!(
        error.contains(&format!(
            "needs the .NET 10 runtime, which `{FAKE_DOTNET}` doesn't have: install the .NET 10 runtime alongside your app's SDK"
        )),
        "{error}"
    );
    assert!(!error.contains("You must install"), "{error}");
}

#[test]
fn a_programs_error_is_its_failure_and_what_it_said_before_is_logged() {
    let fixture = with_programs("error", "Projections.Program.dll");
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    fake.failed_helper = Some("restoring\nerror: dotnet-di requires inputs.factoryType and inputs.factoryMethod together\n".into());
    let definition = json!({"id":"api","extractor":"dotnet-public-api", "inputs":{"project":"App.csproj","dotnet":FAKE_DOTNET}});
    let cx = fake.context(&fixture.0.join("repository"), definition);
    let error = program(&cx, &CONTRACT, "Projections.Program.dll").unwrap_err();
    // Its own words are its first error, which stays in the run's log; the shared summary is the bridge's.
    let failed = projections_extractor_sdk::Failed::summarized(&error, projections_extractor_sdk::Summaries::Sdk);
    assert_eq!(failed.summary, "The dotnet-public-api program failed: the run's log says why");
    assert_eq!(
        failed.first.map(|first| first.message).as_deref(),
        Some("dotnet-di requires inputs.factoryType and inputs.factoryMethod together")
    );
    assert_eq!(cx.diagnostics(), "restoring\n");
}

#[test]
fn a_program_that_quotes_its_helpers_missing_runtime_fails_with_its_own_error() {
    let fixture = with_programs("helper-runtime", "Projections.Program.dll");
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    fake.failed_helper = Some(
        "You must install or update .NET to run this application.\nFramework: 'Microsoft.NETCore.App', version '8.0.0'\nerror: The .NET helper failed to start\n".into(),
    );
    let error = format!("{:#}", fixture.program(&fake).unwrap_err());
    assert_eq!(
        error,
        "The dotnet-public-api program failed: the run's log says why. First: The .NET helper failed to start"
    );
}

#[test]
fn a_programs_failure_report_is_its_failure_with_its_first_error_and_its_stderr_logged() {
    let fixture = with_programs("report", "Projections.Program.dll");
    let mut fake = Fake::new(Some(fixture.0.join("collectors")), false);
    fake.failed_helper = Some("System.InvalidOperationException: IdentityUrl is required\n   at Program.Main()\nerror: The .NET helper failed with System.InvalidOperationException\n".into());
    fake.failed_report = Some(
        json!({"protocolVersion": 0, "failure": {"summary": "The .NET helper failed with System.InvalidOperationException",
            "first": {"message": "System.InvalidOperationException: IdentityUrl is required"}}})
        .to_string(),
    );
    let definition = json!({"id":"api","extractor":"dotnet-public-api", "inputs":{"project":"App.csproj","dotnet":FAKE_DOTNET}});
    let cx = fake.context(&fixture.0.join("repository"), definition);
    let error = program(&cx, &CONTRACT, "Projections.Program.dll").unwrap_err();
    // Reported, it reaches the runner as its summary and first error, which the shared reason ends with where the
    // whole error is (`.decisions/0034`), and the whole error is in the run's log.
    let failed = error
        .downcast_ref::<projections_extractor_sdk::Failed>()
        .expect("the program's failure report");
    assert_eq!(failed.summary, "The .NET helper failed with System.InvalidOperationException");
    assert_eq!(
        failed.first.as_ref().unwrap().message,
        "System.InvalidOperationException: IdentityUrl is required"
    );
    assert!(cx.diagnostics().contains("   at Program.Main()"), "{}", cx.diagnostics());
}

#[test]
fn a_revision_without_the_project_needs_no_program() {
    // No programs at all: a revision before the project was added is empty, whatever this machine's .NET can run.
    let fixture = installed("absent-project");
    let fake = Fake::new(Some(fixture.0.join("collectors")), false);
    let definition = json!({"id":"api","extractor":"dotnet-public-api", "inputs":{"project":"Missing.csproj","dotnet":FAKE_DOTNET}});
    let extraction = program(
        &fake.context(&fixture.0.join("repository"), definition),
        &CONTRACT,
        "Projections.Program.dll",
    )
    .unwrap();
    assert_eq!(extraction["entities"], json!([]));
    assert!(fake.runs().is_empty());
    // An existing project with half a factory is refused before the program is looked up or started.
    let fixture = installed("half-factory");
    let fake = Fake::new(Some(fixture.0.join("collectors")), false);
    let definition =
        json!({"id":"di","extractor":"dotnet-di", "inputs":{"project":"App.csproj","factoryType":"App.Composition","dotnet":FAKE_DOTNET}});
    let composition = Contract {
        composition: true,
        ..CONTRACT
    };
    let error = program(
        &fake.context(&fixture.0.join("repository"), definition),
        &composition,
        "Projections.Program.dll",
    )
    .unwrap_err();
    assert!(
        format!("{error:#}").contains("requires inputs.factoryType and inputs.factoryMethod together"),
        "{error:#}"
    );
    assert!(fake.runs().is_empty());
    // Its inputs are checked all the same.
    let definition =
        json!({"id":"api","extractor":"dotnet-public-api", "inputs":{"project":"Missing.csproj","configuration":42,"dotnet":FAKE_DOTNET}});
    let error = program(
        &fake.context(&fixture.0.join("repository"), definition),
        &CONTRACT,
        "Projections.Program.dll",
    )
    .unwrap_err();
    assert!(format!("{error:#}").contains("configuration"), "{error:#}");
}

#[test]
fn a_distribution_without_the_programs_fails_explicitly() {
    let fixture = installed("no-programs");
    let fake = Fake::new(Some(fixture.0.join("collectors")), false);
    let error = format!("{:#}", fixture.program(&fake).unwrap_err());
    assert!(error.contains("built without the prebuilt .NET built-ins' programs"), "{error}");
    assert!(fake.runs().is_empty());
    // One with other programs, but not the one asked for, is missing it all the same.
    let partial = with_programs("partial-programs", "Projections.Other.dll");
    let fake = Fake::new(Some(partial.0.join("collectors")), false);
    let error = format!("{:#}", partial.program(&fake).unwrap_err());
    assert!(error.contains("built without the prebuilt .NET built-ins' programs"), "{error}");
    assert!(error.contains("Projections.Program.dll is missing"), "{error}");
    assert!(fake.runs().is_empty());
}

#[test]
fn a_dotnet_given_by_hand_is_rejected_as_the_input_is() {
    let root = std::env::temp_dir();
    let cx = testing::trusted(&root, json!({"id": "x", "extractor": "nuget-dependencies", "inputs": {}}));
    for given in ["", " "] {
        let input = testing::trusted(
            &root,
            json!({"id": "x", "extractor": "nuget-dependencies", "inputs": {"dotnet": given}}),
        );
        let expected = format!("{:#}", Dotnet::executable(&input).unwrap_err());
        assert_eq!(format!("{:#}", Dotnet::resolve(&cx, given).unwrap_err()), expected, "{given:?}");
    }
}
