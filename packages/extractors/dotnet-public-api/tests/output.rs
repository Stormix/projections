//! dotnet-public-api's output, pinned: the extraction (or failure) it writes for each fixture and input, byte for byte,
//! so a change to how it is built can prove its output unchanged. It also pins the facts the helper gathers for the
//! partials fixture, which the `GitHubNext.Projections.Extractors.PublicApi` library's tests draw from.
//!
//! It builds real projects, so it runs only when the native .NET suites are selected (`PROJECTIONS_NATIVE_DOTNET=1` or
//! `PROJECTIONS_NATIVE_TESTS=1`), with a .NET SDK (`PROJECTIONS_DOTNET_EXECUTABLE`, default `dotnet` on `PATH`). The
//! fixtures' packages are restored once from `PROJECTIONS_NUGET_SOURCE` (default the package feed proxy CI uses), then
//! extraction restores only from that cache.

use projections_extractor_dotnet_public_api::collect;
use projections_extractor_dotnet_support::{Contract, testing::facts};
use projections_extractor_sdk::{Context, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

/// The feed the fixtures' packages are restored from once, before extraction runs offline.
const NUGET_SOURCE: &str = "https://packagefeedproxy.microsoft.io/nuget/v3/index.json";

/// The variables an extraction is granted, when this process has them.
const GRANTED: [&str; 4] = ["HOME", "TMPDIR", "NUGET_PACKAGES", "DOTNET_ROOT"];

fn selected() -> bool {
    ["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]
        .iter()
        .any(|name| std::env::var(name).as_deref() == Ok("1"))
}

/// The `dotnet` the extractions run, as an absolute path: `PROJECTIONS_DOTNET_EXECUTABLE`, or `dotnet` found on `PATH`.
fn dotnet() -> String {
    let executable = std::env::var("PROJECTIONS_DOTNET_EXECUTABLE").unwrap_or_else(|_| "dotnet".into());
    if Path::new(&executable).components().count() > 1 {
        return executable;
    }
    std::env::var_os("PATH")
        .iter()
        .flat_map(std::env::split_paths)
        .map(|directory| directory.join(&executable))
        .find(|candidate| candidate.is_file())
        .map(|found| found.to_string_lossy().into_owned())
        .unwrap_or_else(|| panic!("{executable} isn't on PATH; set PROJECTIONS_DOTNET_EXECUTABLE"))
}

fn support() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../dotnet-support")
}

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn goldens() -> PathBuf {
    fixtures().join("goldens")
}

/// What the helper reads for `dotnet-public-api`: the facts its stages draw from.
const FACTS: Contract = Contract {
    id: "dotnet-public-api",
    schema: "api/v0",
    composition: false,
    validate: |_| Ok(()),
};

/// The fixtures of the `GitHubNext.Projections.Extractors.PublicApi` library's tests, which read the facts pinned here.
fn library_fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-dotnet/test/GitHubNext.Projections.Extractors.PublicApi.Tests/fixtures")
}

/// A scratch directory under the workspace's `target`, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../target/dotnet-public-api-output")
            .join(format!("{}-{stamp}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        Self(root.canonicalize().unwrap())
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name();
        if ["bin", "obj"].iter().any(|skipped| name == *skipped) {
            continue;
        }
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(&name));
        } else {
            fs::copy(entry.path(), to.join(&name)).unwrap();
        }
    }
}

fn succeed(command: &mut Command) {
    let status = command.status().unwrap_or_else(|error| panic!("{command:?}: {error}"));
    assert!(status.success(), "{command:?} failed: {status}");
}

/// The helper and the built-ins' programs ship prebuilt: publish them, as the Projections build does.
fn publish() {
    succeed(
        Command::new(std::env::var("PROJECTIONS_NODE").unwrap_or_else(|_| "node".into()))
            .arg(support().join("scripts/publish.mjs"))
            .env("PROJECTIONS_DOTNET_EXECUTABLE", dotnet()),
    );
}

/// Restores `project` under `root` into `packages`, then removes every package source from `root`, so extraction
/// restores only from that cache.
fn prime(root: &Path, project: &str, packages: &Path, home: &Path) {
    let source = std::env::var("PROJECTIONS_NUGET_SOURCE").unwrap_or_else(|_| NUGET_SOURCE.into());
    succeed(
        Command::new(dotnet())
            .current_dir(root)
            .args(["restore", project, "--source", &source, "--verbosity", "quiet"])
            .env("NUGET_PACKAGES", packages)
            .env("DOTNET_CLI_HOME", home)
            .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
            .env("DOTNET_NOLOGO", "1"),
    );
    fs::write(
        root.join("nuget.config"),
        "<configuration><packageSources><clear /></packageSources><auditSources><clear /></auditSources></configuration>\n",
    )
    .unwrap();
}

/// Compares `actual` with the file at `path`, byte for byte, or writes it there with `PROJECTIONS_UPDATE_GOLDEN=1`.
fn golden(path: &Path, actual: &str) {
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        fs::write(path, actual).unwrap();
        return;
    }
    let expected =
        fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}; set PROJECTIONS_UPDATE_GOLDEN=1 to write it", path.display()));
    assert!(
        expected == actual,
        "{} differs from the output; set PROJECTIONS_UPDATE_GOLDEN=1 to accept:\n{actual}",
        path.display()
    );
}

/// What an extraction runs with: its scratch directory, the packages it restores from and the variables it is granted.
struct Run {
    scratch: PathBuf,
    packages: PathBuf,
    variables: BTreeMap<String, String>,
}

impl Run {
    /// `text` as any machine writes it: this run's directories written `<scratch>` and `<packages>`, and the `dotnet`
    /// it ran `<dotnet>`.
    fn normalized(&self, text: &str) -> String {
        text.replace(&self.packages.to_string_lossy().into_owned(), "<packages>")
            .replace(&self.scratch.to_string_lossy().into_owned(), "<scratch>")
            .replace(&dotnet(), "<dotnet>")
    }

    fn context(&self, root: &Path, inputs: Value, trusted: bool) -> Context {
        let mut inputs = inputs;
        inputs["dotnet"] = json!(dotnet());
        let definition = json!({"id": "api", "extractor": "dotnet-public-api", "inputs": inputs,
            "execution": {"timeoutMs": 300000, "network": false, "environment": GRANTED}});
        let mut request = testing::request(root, definition, trusted);
        // A scratch copy, not a Git checkout, as the CLI says of a materialized revision.
        request["repository"]["mode"] = json!("materialized");
        Context::new("dotnet-public-api", request)
            .unwrap()
            .with_environment(self.variables.clone())
    }

    /// Pins what collecting `root` with `inputs` writes: the extraction as `<name>.json`, or the failure as `<name>.txt`.
    fn check(&self, name: &str, root: &Path, inputs: Value, trusted: bool) {
        let cx = self.context(root, inputs, trusted);
        match testing::extract(&cx, collect) {
            Ok(extraction) => golden(
                &goldens().join(format!("{name}.json")),
                &self.normalized(&format!("{}\n", serde_json::to_string_pretty(&extraction).unwrap())),
            ),
            Err(error) => golden(&goldens().join(format!("{name}.txt")), &self.normalized(&format!("{error:#}\n"))),
        }
    }

    /// Pins the facts the helper gathers from `root` with `inputs` as the library's test fixture `<name>`.
    fn facts(&self, name: &str, root: &Path, inputs: Value) {
        let gathered = facts(&self.context(root, inputs, true), &FACTS).unwrap();
        golden(
            &library_fixtures().join(name),
            &self.normalized(&format!("{}\n", serde_json::to_string_pretty(&gathered).unwrap())),
        );
    }
}

#[test]
fn native_dotnet_public_api_output_is_pinned() {
    if !selected() {
        return;
    }
    publish();
    fs::create_dir_all(goldens()).unwrap();
    let scratch = Scratch::new();
    let packages = scratch.0.join("packages");
    let home = scratch.0.join("home");
    let mut variables = BTreeMap::from([("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned())]);
    for name in GRANTED.iter().chain(&["PATH"]) {
        if let Ok(value) = std::env::var(name)
            && *name != "NUGET_PACKAGES"
        {
            variables.insert((*name).to_owned(), value);
        }
    }
    let run = Run {
        scratch: scratch.0.clone(),
        packages: packages.clone(),
        variables,
    };
    // Partial types declared in two files, one of them by a source generator; records, function pointers, an
    // interface's parameters and an enum's constants.
    let partials = scratch.0.join("partials");
    copy(&fixtures().join("partials"), &partials);
    prime(&partials, "Partials.csproj", &packages, &home);
    run.check("partials", &partials, json!({"project": "Partials.csproj"}), true);
    run.facts("partials.facts.json", &partials, json!({"project": "Partials.csproj"}));
    // A library before and after every change compatibility classifies.
    for side in ["before", "after"] {
        let root = scratch.0.join(side);
        copy(&fixtures().join("compatibility").join(side), &root);
        prime(&root, "Payments.csproj", &packages, &home);
        run.check(&format!("compatibility-{side}"), &root, json!({"project": "Payments.csproj"}), true);
    }
    // An application with packages, one of them a source generator (Vogen).
    let application = scratch.0.join("application");
    copy(&support().join("tests/fixtures/application"), &application);
    prime(&application, "Fixture.csproj", &packages, &home);
    run.check("application", &application, json!({"project": "Fixture.csproj"}), true);
    // A project whose one target framework is declared in TargetFrameworks builds as a single-framework one, with the
    // compiler arguments the helper replays (#1657).
    let single = scratch.0.join("single-framework");
    fs::create_dir_all(&single).unwrap();
    fs::write(
        single.join("Single.csproj"),
        "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFrameworks>net8.0</TargetFrameworks></PropertyGroup></Project>\n",
    )
    .unwrap();
    fs::write(single.join("Api.cs"), "public class Api { public int Value { get; set; } }\n").unwrap();
    prime(&single, "Single.csproj", &packages, &home);
    run.check("single-framework", &single, json!({"project": "Single.csproj"}), true);
    // A revision without the project describes nothing; without trust or a project, nothing runs.
    run.check("absent-project", &application, json!({"project": "Missing/Missing.csproj"}), true);
    run.check("untrusted", &application, json!({"project": "Fixture.csproj"}), false);
    run.check("no-project", &application, json!({}), true);
    // A snapshot is read as it is.
    let snapshot = scratch.0.join("snapshot");
    fs::create_dir_all(&snapshot).unwrap();
    fs::copy(fixtures().join("api.json"), snapshot.join("api.json")).unwrap();
    run.check("snapshot", &snapshot, json!({"snapshot": "api.json"}), true);
}
