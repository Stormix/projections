//! dotnet-di's output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and input,
//! byte for byte, so a change to how it is built can prove its output unchanged.
//!
//! It builds and runs real applications, so it runs only when the native .NET suites are selected
//! (`PROJECTIONS_NATIVE_DOTNET=1` or `PROJECTIONS_NATIVE_TESTS=1`), with a .NET SDK (`PROJECTIONS_DOTNET_EXECUTABLE`,
//! default `dotnet` on `PATH`) and the .NET 8 runtime, which CI installs: the helper runs on the oldest installed
//! runtime it supports, so the output is .NET 8's whichever later runtimes are installed. The fixtures' packages are
//! restored once from `PROJECTIONS_NUGET_SOURCE` (default the package feed proxy CI uses), then extraction restores only
//! from that cache.

use projections_extractor_dotnet_di::collect;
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
const GRANTED: [&str; 5] = ["HOME", "TMPDIR", "NUGET_PACKAGES", "DOTNET_ROOT", "DOTNET_ROLL_FORWARD"];

/// The variable that selects the runtime a framework-dependent app runs on.
const ROLL_FORWARD: &str = "DOTNET_ROLL_FORWARD";

/// The lowest installed major runtime at or above the helper's own, .NET 8.
const OLDEST_RUNTIME: &str = "Major";

/// A stack frame of the helper's failure: it names the helper's own methods, which are no part of what it reports.
const FRAME: &str = "   at ";

/// The line .NET writes between the frames of a stack trace's parts.
const TRACE_SEPARATOR: &str = "--- End of ";

/// What precedes the line and column of a diagnostic in an MSBuild targets file, which an SDK's servicing release moves.
const TARGETS_POSITION: &str = ".targets(";

/// The start of the name of an extraction's own scratch directory, which a suffix unique to it follows.
const EXTRACTION_SCRATCH: &str = ".projections-dotnet-";

/// `text` with the run of characters `part` accepts after each `prefix` written `with`.
fn replaced_after(text: &str, prefix: &str, part: impl Fn(char) -> bool, with: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(prefix) {
        let after = at + prefix.len();
        out.push_str(&rest[..after]);
        let length = rest[after..].find(|character: char| !part(character)).unwrap_or(rest.len() - after);
        if length > 0 {
            out.push_str(with);
        }
        rest = &rest[after + length..];
    }
    out.push_str(rest);
    out
}

fn selected() -> bool {
    ["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]
        .iter()
        .any(|name| std::env::var(name).as_deref() == Ok("1"))
}

/// The `dotnet` the extractions run, as an absolute path: `PROJECTIONS_DOTNET_EXECUTABLE`, or `dotnet` found on `PATH`.
/// A bare command name would be normalized wherever its letters appear (in `dotnet-di`, say), so it is resolved.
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

/// What the helper reads for `dotnet-di`: the facts its stages draw from.
const FACTS: Contract = Contract {
    id: "dotnet-di",
    schema: "architecture/v0",
    composition: true,
    validate: |_| Ok(()),
};

/// The fixtures of the `GitHubNext.Projections.Extractors.DotnetServices` library's tests, whose conformance test reads
/// the facts pinned here.
fn library_fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-dotnet/test/GitHubNext.Projections.Extractors.DotnetServices.Tests/fixtures")
}

fn goldens() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/goldens")
}

/// A scratch directory under the workspace's `target`, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../target/dotnet-di-output")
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

/// The helper ships prebuilt: publish it, as the Projections build does.
fn publish_helper() {
    succeed(
        Command::new(std::env::var("PROJECTIONS_NODE").unwrap_or_else(|_| "node".into()))
            .arg(support().join("scripts/publish.mjs"))
            .env("PROJECTIONS_DOTNET_EXECUTABLE", dotnet()),
    );
}

/// Restores `projects` under `root` into `packages`, then removes every package source from `root`, so extraction
/// restores only from that cache.
fn prime(root: &Path, projects: &[&str], packages: &Path, home: &Path) {
    let source = std::env::var("PROJECTIONS_NUGET_SOURCE").unwrap_or_else(|_| NUGET_SOURCE.into());
    for project in projects {
        succeed(
            Command::new(dotnet())
                .current_dir(root)
                .args(["restore", project, "--source", &source, "--verbosity", "quiet"])
                .env("NUGET_PACKAGES", packages)
                .env("DOTNET_CLI_HOME", home)
                .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
                .env("DOTNET_NOLOGO", "1"),
        );
    }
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
    /// `text` as any machine writes it: this run's directories written `<scratch>` and `<packages>`, the extraction's
    /// own scratch directory `<temp>/<extraction>`, the `dotnet` it ran `<dotnet>`, its SDK's version `<version>` and a
    /// position in a targets file `<position>`;
    /// and without the helper's stack frames, which name its own methods, or the count of the lines omitted after them.
    fn normalized(&self, text: &str) -> String {
        let executable = dotnet();
        // The installation its SDK paths are under: the directory of the executable a link (`/usr/bin/dotnet`) names.
        let root = fs::canonicalize(&executable)
            .unwrap_or_else(|_| PathBuf::from(&executable))
            .parent()
            .map(|root| root.to_string_lossy().into_owned())
            .filter(|root| !root.is_empty());
        let mut text = text
            .replace(&self.packages.to_string_lossy().into_owned(), "<packages>")
            .replace(&self.scratch.to_string_lossy().into_owned(), "<scratch>")
            .replace(&executable, "<dotnet>");
        if let Some(root) = root {
            text = text.replace(&root, "<dotnet-root>");
        }
        let text = replaced_after(&text, "<dotnet-root>/sdk/", |character| character != '/', "<version>");
        let text = replaced_after(
            &text,
            TARGETS_POSITION,
            |character| character.is_ascii_digit() || character == ',',
            "<position>",
        );
        let temp = std::env::temp_dir().to_string_lossy().trim_end_matches('/').to_owned();
        let text = replaced_after(
            &text.replace(&format!("{temp}/{EXTRACTION_SCRATCH}"), &format!("<temp>/{EXTRACTION_SCRATCH}")),
            &format!("<temp>/{EXTRACTION_SCRATCH}"),
            |character| character.is_ascii_alphanumeric() || character == '-',
            "<extraction>",
        );
        let mut out = String::new();
        for line in text.lines() {
            if line.starts_with(FRAME) || line.starts_with(TRACE_SEPARATOR) || line.starts_with(&format!("   {TRACE_SEPARATOR}")) {
                continue;
            }
            match line
                .strip_prefix('[')
                .and_then(|rest| rest.split_once(" more "))
                .and_then(|(count, rest)| Some((count, rest.split_once("of output omitted")?.1)))
            {
                // The count, without where the rest is said to be.
                Some((count, rest)) if count.parse::<usize>().is_ok() && rest.ends_with(']') => {
                    out.push_str(&format!("[lines of output omitted{rest}"));
                }
                _ => out.push_str(line),
            }
            out.push('\n');
        }
        out
    }

    fn context(&self, root: &Path, inputs: Value, trusted: bool, granted: &[&str], variables: &BTreeMap<String, String>) -> Context {
        let mut inputs = inputs;
        inputs["dotnet"] = json!(dotnet());
        let definition = json!({"id": "services", "extractor": "dotnet-di", "inputs": inputs,
            "execution": {"timeoutMs": 300000, "network": false, "environment": granted}});
        let mut request = testing::request(root, definition, trusted);
        // A scratch copy, not a Git checkout, as the CLI says of a materialized revision: the built-in's C# program
        // reads the request as the protocol has it, and lists such a revision's files by walking it.
        request["repository"]["mode"] = json!("materialized");
        let mut environment = self.variables.clone();
        environment.extend(variables.clone());
        Context::new("dotnet-di", request).unwrap().with_environment(environment)
    }

    /// Pins what collecting `root` with `inputs` writes: the extraction as `<name>.json` (or the failure as
    /// `<name>.txt`), and its diagnostics as `<name>.diagnostics.txt` when it has any.
    fn check(&self, name: &str, root: &Path, inputs: Value) {
        self.check_with(name, root, inputs, true, &BTreeMap::new());
    }

    fn check_with(&self, name: &str, root: &Path, inputs: Value, trusted: bool, variables: &BTreeMap<String, String>) {
        let mut granted: Vec<&str> = GRANTED.to_vec();
        granted.extend(variables.keys().map(String::as_str));
        let cx = self.context(root, inputs, trusted, &granted, variables);
        match testing::extract(&cx, collect) {
            Ok(extraction) => golden(
                &goldens().join(format!("{name}.json")),
                &self.normalized(&format!("{}\n", serde_json::to_string_pretty(&extraction).unwrap())),
            ),
            Err(error) => golden(&goldens().join(format!("{name}.txt")), &self.normalized(&format!("{error:#}\n"))),
        }
        let diagnostics = self.normalized(&cx.diagnostics());
        let file = goldens().join(format!("{name}.diagnostics.txt"));
        if !diagnostics.is_empty() || file.exists() {
            golden(&file, &diagnostics);
        }
    }
}

#[test]
fn native_dotnet_di_output_is_pinned() {
    if !selected() {
        return;
    }
    publish_helper();
    fs::create_dir_all(goldens()).unwrap();
    let scratch = Scratch::new();
    let packages = scratch.0.join("packages");
    let home = scratch.0.join("home");
    let fixtures = support().join("tests/fixtures");
    let mut variables = BTreeMap::from([("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned())]);
    for name in GRANTED {
        if let Ok(value) = std::env::var(name)
            && name != "NUGET_PACKAGES"
        {
            variables.insert(name.to_owned(), value);
        }
    }
    for name in ["PATH", "TMPDIR"] {
        if let Ok(value) = std::env::var(name) {
            variables.insert(name.to_owned(), value);
        }
    }
    // The helper runs on the oldest installed runtime it supports (CI's .NET 8), as the native tool suites run it: what
    // the hosts' frameworks register, and how the runtime words a failure, are then .NET 8's whichever later runtimes
    // are installed, and the telemetry host's packages are newer than the runtime's copies.
    variables.insert(ROLL_FORWARD.to_owned(), OLDEST_RUNTIME.to_owned());
    let run = Run {
        scratch: scratch.0.clone(),
        packages: packages.clone(),
        variables,
    };

    // An explicit factory of the application fixture, and each of its variants.
    let application = scratch.0.join("application");
    copy(&fixtures.join("application"), &application);
    prime(&application, &["Fixture.csproj"], &packages, &home);
    let factory = |method: &str, variant: &str| {
        json!({"project": "Fixture.csproj", "assembly": "bin/Fixture/release/Fixture.dll",
            "factoryType": "Fixture.Composition", "factoryMethod": method, "variant": variant})
    };
    run.check("services", &application, factory("Services", "baseline"));
    for variant in ["lifetime", "audit", "inserted"] {
        run.check(&format!("services-{variant}"), &application, factory("Services", variant));
    }
    run.check("services-async", &application, factory("AsyncServices", "baseline"));
    run.check("services-parameterless", &application, factory("ParameterlessServices", "baseline"));
    // A factory of something else, and factories that aren't there or are named only in part.
    run.check("not-services", &application, factory("Database", "baseline"));
    run.check("missing-method", &application, factory("Missing", "baseline"));
    run.check(
        "missing-type",
        &application,
        json!({"project": "Fixture.csproj", "factoryType": "Fixture.Missing", "factoryMethod": "Services", "variant": "baseline"}),
    );
    run.check(
        "factory-type-only",
        &application,
        json!({"project": "Fixture.csproj", "factoryType": "Fixture.Composition"}),
    );
    // Inputs it refuses, and a revision without what they name.
    run.check(
        "host-setting",
        &application,
        json!({"project": "Fixture.csproj", "appConfiguration": {"Environment": "Production"}}),
    );
    run.check(
        "not-configuration",
        &application,
        json!({"project": "Fixture.csproj", "appConfiguration": ["IdentityUrl"]}),
    );
    run.check_with("untrusted", &application, factory("Services", "baseline"), false, &BTreeMap::new());
    run.check("project-absent", &application, json!({"project": "Missing/Missing.csproj"}));
    run.check("assembly-absent", &application, json!({"assembly": "bin/Missing.dll"}));
    run.check(
        "missing-assembly",
        &application,
        json!({"project": "Fixture.csproj", "assembly": "bin/Missing.dll", "factoryType": "Fixture.Composition", "factoryMethod": "Services"}),
    );
    // An application registered by house conventions: what the built-in draws, and the facts the library's
    // conformance test composes its own conventions over.
    let fernhollow = scratch.0.join("fernhollow");
    copy(&fixtures.join("fernhollow"), &fernhollow);
    prime(&fernhollow, &["Fernhollow.csproj"], &packages, &home);
    let conventions = json!({"project": "Fernhollow.csproj", "factoryType": "Fernhollow.Composition", "factoryMethod": "Services"});
    run.check("fernhollow", &fernhollow, conventions.clone());
    let cx = run.context(&fernhollow, conventions, true, &GRANTED, &BTreeMap::new());
    let gathered = facts(&cx, &FACTS).unwrap();
    golden(
        &library_fixtures().join("fernhollow.facts.json"),
        &format!("{}\n", serde_json::to_string_pretty(&gathered).unwrap()),
    );

    // A pre-exported snapshot, and a revision without it.
    let snapshot = scratch.0.join("snapshot");
    fs::create_dir_all(snapshot.join("exports")).unwrap();
    fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/di.json"),
        snapshot.join("exports/di.json"),
    )
    .unwrap();
    run.check_with(
        "snapshot",
        &snapshot,
        json!({"snapshot": "exports/di.json"}),
        false,
        &BTreeMap::new(),
    );
    run.check_with(
        "snapshot-absent",
        &snapshot,
        json!({"snapshot": "exports/missing.json"}),
        false,
        &BTreeMap::new(),
    );

    // Applications without a factory: their hosts, found the way `dotnet ef` finds them.
    let hosts = scratch.0.join("hosts");
    copy(&fixtures.join("hosts"), &hosts);
    let projects = [
        "GenericHost/GenericHost.csproj",
        "WebHost/WebHost.csproj",
        "MinimalHost/MinimalHost.csproj",
        "TelemetryHost/TelemetryHost.csproj",
        "RoslynHost/RoslynHost.csproj",
        "ConfiguredHost/ConfiguredHost.csproj",
        "EfCore6Host/EfCore6Host.csproj",
        "EfCore5Host/EfCore5Host.csproj",
    ];
    prime(&hosts, &projects, &packages, &home);
    let project = |project: &str| json!({"project": project});
    run.check("generic-host", &hosts, project("GenericHost/GenericHost.csproj"));
    run.check(
        "generic-host-production",
        &hosts,
        json!({"project": "GenericHost/GenericHost.csproj", "environment": "Production"}),
    );
    run.check("web-host", &hosts, project("WebHost/WebHost.csproj"));
    run.check("minimal-host", &hosts, project("MinimalHost/MinimalHost.csproj"));
    run.check("roslyn-host", &hosts, project("RoslynHost/RoslynHost.csproj"));
    run.check("efcore6-host", &hosts, project("EfCore6Host/EfCore6Host.csproj"));
    run.check("efcore5-host", &hosts, project("EfCore5Host/EfCore5Host.csproj"));
    let telemetry = |options: Value| {
        let mut inputs = project("TelemetryHost/TelemetryHost.csproj");
        for (key, value) in options.as_object().unwrap() {
            inputs[key] = value.clone();
        }
        inputs
    };
    run.check("telemetry-host", &hosts, telemetry(json!({})));
    for (name, method) in [("telemetry-adapter", "Services"), ("telemetry-posted", "Posted")] {
        run.check(
            name,
            &hosts,
            telemetry(json!({"factoryType": "TelemetryHost.Adapter", "factoryMethod": method, "greeter": "registered"})),
        );
    }
    run.check(
        "telemetry-missing",
        &hosts,
        telemetry(json!({"factoryType": "TelemetryHost.Missing", "factoryMethod": "Services"})),
    );
    // An application that requires configuration to build its host: without it, with placeholders, and with a granted
    // variable, which wins over its placeholder.
    let configured = "ConfiguredHost/ConfiguredHost.csproj";
    run.check("configured-host", &hosts, project(configured));
    run.check(
        "configured-host-placeholders",
        &hosts,
        json!({"project": configured, "appConfiguration": {"IdentityUrl": "http://localhost", "Mode": "placeholder"}}),
    );
    run.check_with(
        "configured-host-granted",
        &hosts,
        json!({"project": configured, "appConfiguration": {"IdentityUrl": "http://localhost"}}),
        true,
        &BTreeMap::from([("ASPNETCORE_IDENTITYURL".to_owned(), "granted, not a URI".to_owned())]),
    );
}
