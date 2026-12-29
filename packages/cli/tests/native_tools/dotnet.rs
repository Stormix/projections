//! .NET: the host and design-time conventions, Roslyn and EF Core, NuGet
//! restore and API compatibility.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use projections_cli::runtime::Runner;
use regex::Regex;
use serde_json::{Value, json};

use crate::common::{
    ECOSYSTEM_ENVIRONMENT, Scratch, api_compatibility, canonical, captured, collect, compare, copy, count, definition, ecosystem, fixtures,
    items, modified_entities, selected, status_count, succeed, tool, tool_command, verdicts,
};

/// The SDK's first-run changes to the machine, which a private `DOTNET_CLI_HOME` would make on every restore here,
/// turned off as extraction turns them off (`FIRST_RUN` in dotnet-support's toolchain).
const FIRST_RUN: [(&str, &str); 3] = [
    ("DOTNET_ADD_GLOBAL_TOOLS_TO_PATH", "false"),
    ("DOTNET_GENERATE_ASPNET_CERTIFICATE", "false"),
    ("DOTNET_SKIP_WORKLOAD_INTEGRITY_CHECK", "true"),
];

/// The helper ships prebuilt: publish it once per test run, as the Projections build does.
fn publish_dotnet_helper(dotnet: &str) {
    static PUBLISHED: std::sync::Once = std::sync::Once::new();
    PUBLISHED.call_once(|| {
        succeed(
            Command::new(tool("PROJECTIONS_NODE", "node"))
                .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("../extractors/dotnet-support/scripts/publish.mjs"))
                .env("PROJECTIONS_DOTNET_EXECUTABLE", dotnet),
        )
    });
}

/// Projects whose build restores more than their own restore does: the Azure Functions worker SDK restores and builds
/// the `WorkerExtensions` project it generates, so they are primed with a build.
const PRIMED_BY_BUILD: [&str; 1] = ["FunctionsHost/FunctionsHost.csproj"];

/// Restores `projects` from the package feed proxy into a fresh package folder, the way CI restores
/// its own projects, then removes every package source from `root`, so extraction
/// can only use packages that are already cached.
fn prime_nuget_packages(dotnet: &str, scratch: &Path, root: &Path, projects: &[&str]) -> PathBuf {
    let packages = scratch.join("packages");
    let prime = scratch.join("prime");
    copy(root, &prime, &[]);
    for project in projects {
        let verb = if PRIMED_BY_BUILD.contains(project) { "build" } else { "restore" };
        let mut restore = tool_command(dotnet, &prime, &["HOME", "TMPDIR", "DOTNET_ROOT"]);
        restore
            .args([
                verb,
                project,
                "--source",
                "https://packagefeedproxy.microsoft.io/nuget/v3/index.json",
                "--verbosity",
                "quiet",
            ])
            .env("NUGET_PACKAGES", &packages)
            .env("DOTNET_CLI_HOME", scratch.join("home"))
            .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
            .env("DOTNET_NOLOGO", "1")
            .envs(FIRST_RUN);
        succeed(&mut restore);
    }
    fs::write(
        root.join("nuget.config"),
        "<configuration><packageSources><clear /></packageSources><auditSources><clear /></auditSources></configuration>\n",
    )
    .unwrap();
    packages
}

/// Applications without adapters: their hosts are discovered the way `dotnet ef`
/// discovers them, and EF Core design-time factories take precedence.
#[test]
fn native_dotnet_host_and_design_time_conventions() {
    if !selected(&["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]) {
        return;
    }
    let dotnet = tool("PROJECTIONS_DOTNET_EXECUTABLE", "dotnet");
    publish_dotnet_helper(&dotnet);
    let scratch = Scratch::new();
    let root = &scratch.0.join("repository");
    copy(&fixtures("dotnet-support").join("hosts"), root, &["bin", "obj"]);
    let projects = [
        "GenericHost/GenericHost.csproj",
        "WebHost/WebHost.csproj",
        "MinimalHost/MinimalHost.csproj",
        "TelemetryHost/TelemetryHost.csproj",
        "RoslynHost/RoslynHost.csproj",
        "FunctionsHost/FunctionsHost.csproj",
        "ScanningHost/ScanningHost.csproj",
        "ConfiguredHost/ConfiguredHost.csproj",
        "EfCore6Host/EfCore6Host.csproj",
        "EfCore5Host/EfCore5Host.csproj",
    ];
    let packages = prime_nuget_packages(&dotnet, &scratch.0, root, &projects);
    if let Ok(version) = std::env::var("PROJECTIONS_DOTNET_SDK_VERSION") {
        fs::write(
            root.join("global.json"),
            json!({"sdk":{"version":version,"rollForward":"latestFeature"}}).to_string(),
        )
        .unwrap();
    }
    let runner = crate::support::runner(root.to_owned(), true).with_executable(env!("CARGO_BIN_EXE_projections"));
    let mut values = std::collections::BTreeMap::from([("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned())]);
    for name in ["HOME", "TMPDIR", "DOTNET_ROOT", "DOTNET_ROLL_FORWARD"] {
        if let Ok(value) = std::env::var(name) {
            values.insert(name.to_owned(), value);
        }
    }
    let host = runner.clone().with_variables(values.clone());
    // A granted variable named in another case than the key, as Linux keeps it: IdentityUrl's, which no URI parses.
    let mut cased = values.clone();
    cased.insert("ASPNETCORE_IDENTITYURL".to_owned(), "granted, not a URI".to_owned());
    let granted = runner.clone().with_variables(cased);
    // Telemetry runs the helper on the oldest installed runtime it supports (CI's .NET 8), so the packages that
    // TelemetryHost carries are newer than the runtime's copies whichever later runtimes are installed.
    values.insert("DOTNET_ROLL_FORWARD".to_owned(), "Major".to_owned());
    let oldest = runner.clone().with_variables(values);
    // Only the project: no assembly, factory or adapter.
    let collect_with = |runner: &Runner, id: &str, project: &str, options: Value| {
        let mut inputs = json!({"project":project,"dotnet":dotnet});
        for (key, value) in options.as_object().unwrap() {
            inputs[key] = value.clone();
        }
        let d = definition(
            id,
            inputs,
            json!({"timeoutMs":300000,"network":false,"environment":["HOME","TMPDIR","NUGET_PACKAGES","DOTNET_ROOT","DOTNET_ROLL_FORWARD"]}),
        );
        captured(root, &d, runner)
    };
    let collect = |id: &str, project: &str, options: Value| collect_with(&host, id, project, options);
    let services = |state: &Value| {
        items(state, "entities")
            .iter()
            .filter(|node| node["kind"] == "service")
            .map(|node| node["label"].as_str().unwrap().to_owned())
            .collect::<std::collections::BTreeSet<_>>()
    };
    let tables = |state: &Value| {
        items(state, "entities")
            .iter()
            .filter(|node| node["kind"] == "table")
            .map(|node| node["label"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    let never_started = |project: &str| {
        assert!(
            !root.join(project).join("started.txt").exists(),
            "{project}'s host must never start"
        );
    };

    // CreateHostBuilder: the host's complete collection, in the Development environment
    // by default, as `dotnet ef` uses.
    let generic = collect("dotnet-di", "GenericHost/GenericHost.csproj", json!({})).unwrap();
    let registered = services(&generic);
    for service in [
        "GenericHost.IClock",
        "GenericHost.Reporter",
        "GenericHost.IDevelopmentDiagnostics",
        "Microsoft.Extensions.Hosting.IHostApplicationLifetime",
        "Microsoft.Extensions.Hosting.IHostedService",
    ] {
        assert!(registered.contains(service), "{service} in {registered:?}");
    }
    let production = collect("dotnet-di", "GenericHost/GenericHost.csproj", json!({"environment":"Production"})).unwrap();
    assert!(!services(&production).contains("GenericHost.IDevelopmentDiagnostics"));
    let error = collect("efcore-schema", "GenericHost/GenericHost.csproj", json!({})).unwrap_err();
    assert!(format!("{error:#}").contains("More than one DbContext"), "{error:#}");
    assert_eq!(
        tables(
            &collect(
                "efcore-schema",
                "GenericHost/GenericHost.csproj",
                json!({"context":"OrdersContext"})
            )
            .unwrap()
        ),
        ["orders"]
    );
    assert_eq!(
        tables(
            &collect(
                "efcore-schema",
                "GenericHost/GenericHost.csproj",
                json!({"context":"GenericHost.AuditContext"})
            )
            .unwrap()
        ),
        ["audit_entries"]
    );
    never_started("GenericHost");

    // IDesignTimeDbContextFactory<T> takes precedence: the web host is never built.
    assert_eq!(
        tables(&collect("efcore-schema", "WebHost/WebHost.csproj", json!({})).unwrap()),
        ["products"]
    );
    assert!(!root.join("WebHost/startup-configured.txt").exists());
    // CreateWebHostBuilder: Startup.ConfigureServices registrations are included.
    let web = services(&collect("dotnet-di", "WebHost/WebHost.csproj", json!({})).unwrap());
    for service in ["WebHost.IGreeter", "Microsoft.AspNetCore.Hosting.IWebHostEnvironment"] {
        assert!(web.contains(service), "{service} in {web:?}");
    }
    assert!(root.join("WebHost/startup-configured.txt").exists());
    never_started("WebHost");

    // Minimal hosting: the entry point runs until it builds its host, despite its
    // catch-all handler; ASP.NET Core comes from the installed shared framework.
    let minimal_state = collect("dotnet-di", "MinimalHost/MinimalHost.csproj", json!({})).unwrap();
    let minimal = services(&minimal_state);
    for service in ["MinimalHost.IGreeter", "Microsoft.AspNetCore.Hosting.IWebHostEnvironment"] {
        assert!(minimal.contains(service), "{service} in {minimal:?}");
    }
    // Its Serilog reads its sinks from appsettings.json, finding them through the application's dependency context.
    assert!(
        items(&minimal_state, "entities")
            .iter()
            .any(|node| node["kind"] == "implementation" && node["label"] == "Serilog.Extensions.Logging.SerilogLoggerProvider"),
        "Serilog's logger provider is registered"
    );
    let schema = collect("efcore-schema", "MinimalHost/MinimalHost.csproj", json!({})).unwrap();
    assert_eq!(tables(&schema), ["items"]);
    // EF Core 7 and later report each index column's sort order.
    let index = items(&schema, "entities").iter().find(|entity| entity["kind"] == "index").unwrap();
    assert_eq!(index["data"]["columns"], json!(["Name", "Id"]));
    assert_eq!(index["data"]["descending"], json!([false, true]));
    // A column's databaseType is its EF Core store type.
    for column in schema["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "column")
    {
        assert!(column["data"]["databaseType"].is_string(), "{column}");
        assert_eq!(column["data"]["databaseType"], column["data"]["type"], "{column}");
    }
    never_started("MinimalHost");

    // An application that requires configuration just to build its host: without it, its own error says so; with
    // inputs.appConfiguration, the placeholder is its lowest-priority configuration, so appsettings.json's Mode wins.
    let configured = "ConfiguredHost/ConfiguredHost.csproj";
    let error = collect("dotnet-di", configured, json!({})).unwrap_err();
    assert!(format!("{error:#}").contains("IdentityUrl is required"), "{error:#}");
    let placeholders = json!({"appConfiguration": {"IdentityUrl": "http://localhost", "Mode": "placeholder"}});
    let registered = services(&collect("dotnet-di", configured, placeholders).unwrap());
    for service in ["ConfiguredHost.IdentityEndpoint", "ConfiguredHost.IConfiguredMode"] {
        assert!(registered.contains(service), "{service} in {registered:?}");
    }
    assert!(!registered.contains("ConfiguredHost.IPlaceholderMode"), "{registered:?}");
    // A granted variable wins over the placeholder whatever its case: the host reads the granted value, which here
    // fails the application's own parse, rather than the placeholder, which would build.
    let d = definition(
        "dotnet-di",
        json!({"project": configured, "dotnet": dotnet, "appConfiguration": {"IdentityUrl": "http://localhost"}}),
        json!({"timeoutMs":300000,"network":false,"environment":["HOME","TMPDIR","NUGET_PACKAGES","DOTNET_ROOT","DOTNET_ROLL_FORWARD","ASPNETCORE_IDENTITYURL"]}),
    );
    let error = captured(root, &d, &granted).unwrap_err();
    assert!(format!("{error:#}").contains("URI"), "{error:#}");
    never_started("ConfiguredHost");

    // OpenTelemetry 1.21 brings System.Diagnostics.DiagnosticSource 11, newer than the runtime's: the application's
    // own copy loads, as it does when the application runs, and its host events still stop it.
    let telemetry = |id: &str, options: Value| collect_with(&oldest, id, "TelemetryHost/TelemetryHost.csproj", options);
    let traced = services(&telemetry("dotnet-di", json!({})).unwrap());
    for service in ["TelemetryHost.IGreeter", "OpenTelemetry.Trace.TracerProvider"] {
        assert!(traced.contains(service), "{service} in {traced:?}");
    }
    assert_eq!(tables(&telemetry("efcore-schema", json!({})).unwrap()), ["spans"]);
    never_started("TelemetryHost");
    // An explicit adapter's JsonElement is the application's System.Text.Json 11: the request reaches it.
    let adapted = telemetry(
        "dotnet-di",
        json!({"factoryType":"TelemetryHost.Adapter","factoryMethod":"Services","greeter":"registered"}),
    )
    .unwrap();
    assert_eq!(services(&adapted), ["TelemetryHost.IGreeter".to_owned()].into());
    // The runtime's System.Net.Http.Json binds the application's System.Text.Json 11, which it depends on, so the
    // adapter's JsonSerializerOptions reach its JsonContent.Create.
    let posted = telemetry(
        "dotnet-di",
        json!({"factoryType":"TelemetryHost.Adapter","factoryMethod":"Posted","greeter":"registered"}),
    )
    .unwrap();
    assert_eq!(services(&posted), ["TelemetryHost.IGreeter".to_owned()].into());
    // The helper writes its failure's summary after the stack trace, so the summary survives a long trace, and the
    // error leads with it.
    let failed = telemetry(
        "dotnet-di",
        json!({"factoryType":"TelemetryHost.Missing","factoryMethod":"Services"}),
    )
    .unwrap_err();
    let failed = format!("{failed:#}");
    let summary = failed.find("System.TypeLoadException").unwrap_or_else(|| panic!("{failed}"));
    let trace = failed.find("   at ").unwrap_or_else(|| panic!("{failed}"));
    assert!(summary < trace, "{failed}");

    // Microsoft.CodeAnalysis is only the application's. Its startup reads the types of every loaded assembly, the
    // helper's among them, whose Roslyn references the application's copy satisfies.
    let roslyn = services(&collect("dotnet-di", "RoslynHost/RoslynHost.csproj", json!({})).unwrap());
    for service in ["RoslynHost.IAnalyzer", "RoslynHost.Counter"] {
        assert!(roslyn.contains(service), "{service} in {roslyn:?}");
    }
    assert_eq!(
        tables(&collect("efcore-schema", "RoslynHost/RoslynHost.csproj", json!({})).unwrap()),
        ["snippets"]
    );
    never_started("RoslynHost");

    // An isolated-worker Azure Functions app without Roslyn: the worker reads every type of the entry assembly, which is
    // the application's, so it registers the function metadata provider its source generator added there rather than
    // reading the helper's types, which reference Roslyn.
    let functions_state = collect("dotnet-di", "FunctionsHost/FunctionsHost.csproj", json!({})).unwrap();
    let functions = services(&functions_state);
    for service in [
        "FunctionsHost.IGreeter",
        "Microsoft.Azure.Functions.Worker.Core.FunctionMetadata.IFunctionMetadataProvider",
    ] {
        assert!(functions.contains(service), "{service} in {functions:?}");
    }
    assert!(
        items(&functions_state, "entities")
            .iter()
            .any(|node| node["kind"] == "implementation" && node["label"] == "FunctionsHost.GeneratedFunctionMetadataProvider"),
        "the application's generated function metadata provider is registered"
    );
    never_started("FunctionsHost");

    // An application without Roslyn whose startup reads the types of every loaded assembly, the helper's among them:
    // only dotnet-public-api loads the helper's Roslyn code, so there is nothing for it to fail on.
    let scanning_state = collect("dotnet-di", "ScanningHost/ScanningHost.csproj", json!({})).unwrap();
    assert!(services(&scanning_state).contains("ScanningHost.IPlugin"), "{scanning_state}");
    assert!(
        items(&scanning_state, "entities")
            .iter()
            .any(|node| node["kind"] == "implementation" && node["label"] == "ScanningHost.Greeting"),
        "the application's plugin is registered"
    );
    never_started("ScanningHost");

    // EF Core 6, the oldest supported version, has no ITableIndex.IsDescending (EF Core 7): its indexes, always
    // ascending, read with the null descending EF Core 7 reports for all-ascending indexes.
    let ef6 = collect("efcore-schema", "EfCore6Host/EfCore6Host.csproj", json!({})).unwrap();
    assert_eq!(tables(&ef6), ["orders"]);
    let mut indexes = items(&ef6, "entities")
        .iter()
        .filter(|entity| entity["kind"] == "index")
        .map(|index| json!([index["data"]["columns"], index["data"]["unique"], index["data"]["descending"]]))
        .collect::<Vec<_>>();
    indexes.sort_by_key(|index| index.to_string());
    assert_eq!(indexes, [json!([["Number"], true, null]), json!([["PlacedAt"], false, null])]);
    never_started("EfCore6Host");

    // EF Core 5 is unsupported: said so before its model is read, not in EF Core's own words about it.
    let error = collect("efcore-schema", "EfCore5Host/EfCore5Host.csproj", json!({})).unwrap_err();
    let error = format!("{error:#}");
    assert!(
        error.contains("EF Core 6 or newer with a relational provider is required; this application uses EF Core 5."),
        "{error}"
    );
    assert!(!error.contains("hasn't been initialized"), "{error}");
    never_started("EfCore5Host");

    // An explicit factory still overrides the conventions.
    let error = collect(
        "dotnet-di",
        "GenericHost/GenericHost.csproj",
        json!({"factoryType":"GenericHost.Program"}),
    )
    .unwrap_err();
    assert!(
        format!("{error:#}").contains("factoryType and inputs.factoryMethod together"),
        "{error:#}"
    );
}

#[test]
fn native_dotnet_roslyn_service_collection_and_ef_model_integration() {
    if !selected(&["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]) {
        return;
    }
    let dotnet = tool("PROJECTIONS_DOTNET_EXECUTABLE", "dotnet");
    publish_dotnet_helper(&dotnet);
    let scratch = Scratch::new();
    let root = &scratch.0.join("repository");
    copy(&fixtures("dotnet-support").join("application"), root, &["bin", "obj"]);
    // Prime a package cache with only the fixture's own packages, the way CI restores
    // its project. Extraction then has no package sources: the application build
    // restores from the granted cache and the helper must need no packages at all.
    let packages = prime_nuget_packages(&dotnet, &scratch.0, root, &["Fixture.csproj"]);
    // Optionally select another installed SDK, e.g. 8.0.100, through the repository's global.json.
    if let Ok(version) = std::env::var("PROJECTIONS_DOTNET_SDK_VERSION") {
        fs::write(
            root.join("global.json"),
            json!({"sdk":{"version":version,"rollForward":"latestFeature"}}).to_string(),
        )
        .unwrap();
    }
    // The packages in the folder: not the lock folder and HTTP cache extraction keeps beside them (`.projections-…`).
    let cached = || {
        let mut names = fs::read_dir(&packages)
            .unwrap()
            .map(Result::unwrap)
            .filter(|entry| !entry.file_name().to_string_lossy().starts_with(".projections-"))
            .flat_map(|entry| {
                fs::read_dir(entry.path()).into_iter().flatten().map(move |version| {
                    format!(
                        "{}/{}",
                        entry.file_name().to_string_lossy(),
                        version.unwrap().file_name().to_string_lossy()
                    )
                })
            })
            .collect::<Vec<_>>();
        names.sort();
        names
    };
    let primed = cached();
    assert!(
        !primed
            .iter()
            .any(|name| name.starts_with("microsoft.codeanalysis") || name.starts_with("microsoft.build.locator")),
        "the fixture's own packages must not include the helper's"
    );
    let runner = crate::support::runner(root.to_owned(), true).with_executable(env!("CARGO_BIN_EXE_projections"));
    let mut values = std::collections::BTreeMap::from([("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned())]);
    for name in ["HOME", "TMPDIR", "DOTNET_ROOT", "DOTNET_ROLL_FORWARD"] {
        if let Ok(value) = std::env::var(name) {
            values.insert(name.to_owned(), value);
        }
    }
    let host = runner.clone().with_variables(values);
    let collect = |id: &str, options: Value| {
        let mut inputs = json!({"project":"Fixture.csproj","dotnet":dotnet,
            "assembly":"bin/Fixture/release/Fixture.dll","factoryType":"Fixture.Composition","variant":"baseline"});
        for (key, value) in options.as_object().unwrap() {
            inputs[key] = value.clone();
        }
        let d = definition(
            id,
            inputs,
            json!({"timeoutMs":300000,"network":false,"environment":["HOME","TMPDIR","NUGET_PACKAGES","DOTNET_ROOT","DOTNET_ROLL_FORWARD"]}),
        );
        captured(root, &d, &host)
    };
    let api = collect("dotnet-public-api", json!({})).unwrap();
    let signatures = items(&api, "entities")
        .iter()
        .filter_map(|node| node["data"]["signature"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    for pattern in [
        r"where T : class, new\(\)",
        r"Create\(System.Int32 count = 1\)",
        r"Create\(System.String name\)",
        r"where U : struct",
        r"Name \{ get; \}",
        r"public static class Fixture.Composition",
        r"public sealed class Fixture.Message : Fixture.IMessage",
        r"public enum Fixture.Status : System.Byte",
        r"public readonly record struct Fixture.Identifier",
        r"delegate TResult Fixture.Transform<in T, out TResult>\(T value\)",
        // Implemented only by the SDK's regex source generator.
        r"System.Text.RegularExpressions.Regex Fixture.Patterns.Digits\(\)",
        // Implemented only by Vogen's generator, which loads a dependency from another directory.
        r"public static Fixture.CustomerId Fixture.CustomerId.From\(System.Int32 value\)",
    ] {
        assert!(Regex::new(pattern).unwrap().is_match(&signatures), "Missing {pattern}");
    }
    for hidden in ["Hidden", "secret", "PrivateNested"] {
        assert!(!signatures.contains(hidden));
    }
    // A record's compiler-generated members aren't listed, its hand-written ones are, and its type names the
    // generated ones.
    let members = |record: &str| {
        let prefix = format!("Fixture.{record}.");
        items(&api, "entities")
            .iter()
            .filter_map(|node| node["id"].as_str()?.split_once(&prefix).map(|(_, member)| member.to_owned()))
            .collect::<std::collections::BTreeSet<_>>()
    };
    let generated = |record: &str| {
        let prefix = format!("Fixture.{record}.");
        let id = format!(":T:Fixture.{record}");
        let node = items(&api, "entities")
            .iter()
            .find(|node| node["id"].as_str().is_some_and(|node| node.ends_with(&id)))
            .unwrap();
        node["data"]["contract"]["native"]["generated"]
            .as_array()
            .map_or(&[][..], Vec::as_slice)
            .iter()
            .map(|member| member["id"].as_str().unwrap().split_once(&prefix).unwrap().1.to_owned())
            .collect::<std::collections::BTreeSet<_>>()
    };
    let named = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect();
    assert_eq!(members("Identifier"), named(&["#ctor", "#ctor(System.Int32)", "Value"]));
    assert_eq!(
        generated("Identifier"),
        named(&[
            "Deconstruct(System.Int32@)",
            "Equals(Fixture.Identifier)",
            "Equals(System.Object)",
            "GetHashCode",
            "ToString",
            "op_Equality(Fixture.Identifier,Fixture.Identifier)",
            "op_Inequality(Fixture.Identifier,Fixture.Identifier)",
        ])
    );
    assert_eq!(
        members("CaseInsensitiveRoute"),
        named(&[
            "#ctor(System.String)",
            "Equals(Fixture.CaseInsensitiveRoute)",
            "GetHashCode",
            "Name"
        ])
    );
    let route = generated("CaseInsensitiveRoute");
    assert!(
        route.contains("Deconstruct(System.String@)") && route.contains("ToString"),
        "{route:?}"
    );
    assert!(route.is_disjoint(&members("CaseInsensitiveRoute")), "{route:?}");
    assert!(generated("OpaqueKey").is_empty());
    // Each generated member is described as compatibility compares it: by its contract, and a label without nullable
    // annotations, so a nullable-only change to a positional parameter changes neither.
    let identifier = items(&api, "entities")
        .iter()
        .find(|node| node["id"].as_str().is_some_and(|id| id.ends_with(":T:Fixture.Identifier")))
        .unwrap();
    let deconstruct = identifier["data"]["contract"]["native"]["generated"]
        .as_array()
        .unwrap()
        .iter()
        .find(|member| member["label"].as_str().is_some_and(|label| label.starts_with("Deconstruct")))
        .unwrap();
    assert_eq!(deconstruct["label"], "Deconstruct(out System.Int32)");
    assert_eq!(deconstruct["kind"], "method");
    assert_eq!(deconstruct["data"]["contract"]["signatures"][0]["parameters"][0]["passing"], "out");
    assert_eq!(items(&api, "entities").iter().filter(|node| node["label"] == "Create").count(), 2);
    // The repository's own globalPackagesFolder wins over the user's folder: with an
    // empty user home and no NUGET_PACKAGES, the offline restore succeeds only from
    // the folder nuget.config names.
    let nuget = fs::read_to_string(root.join("nuget.config")).unwrap();
    fs::write(
        root.join("nuget.config"),
        nuget.replace(
            "<configuration>",
            &format!(
                "<configuration><config><add key=\"globalPackagesFolder\" value=\"{}\" /></config>",
                packages.display()
            ),
        ),
    )
    .unwrap();
    let empty_home = scratch.0.join("empty-home");
    fs::create_dir(&empty_home).unwrap();
    let mut configured = std::collections::BTreeMap::from([("HOME".to_owned(), empty_home.to_string_lossy().into_owned())]);
    for name in ["TMPDIR", "DOTNET_ROOT", "DOTNET_ROLL_FORWARD"] {
        if let Ok(value) = std::env::var(name) {
            configured.insert(name.to_owned(), value);
        }
    }
    let repository_configured = runner.clone().with_variables(configured);
    let d = definition(
        "dotnet-public-api",
        json!({"project":"Fixture.csproj","dotnet":dotnet}),
        json!({"timeoutMs":300000,"network":false,"environment":["TMPDIR","DOTNET_ROOT","DOTNET_ROLL_FORWARD"]}),
    );
    let configured_api = captured(root, &d, &repository_configured).unwrap();
    assert_eq!(canonical(&api), canonical(&configured_api));
    assert!(
        !empty_home.join(".nuget").exists(),
        "the user's default folder is not used when nuget.config names one"
    );
    fs::write(root.join("nuget.config"), nuget).unwrap();

    let source = root.join("Composition.cs");
    let before = fs::read_to_string(&source).unwrap();
    fs::write(
        &source,
        before
            .replace("secret += count", "secret += count + 17")
            .replace("private int secret = 1", "private int secret = 999"),
    )
    .unwrap();
    fs::rename(&source, root.join("Moved.cs")).unwrap();
    let unchanged = collect("dotnet-public-api", json!({})).unwrap();
    assert_eq!(
        canonical(&api),
        canonical(&unchanged),
        "bodies, private state and source moves are nonsemantic"
    );
    fs::write(
        root.join("Moved.cs"),
        before
            .replace("public T Create(int count = 1)", "public T Create(int count = 2)")
            .replace("public class PublicApi<T>", "public abstract class PublicApi<T>"),
    )
    .unwrap();
    let changed_api = collect("dotnet-public-api", json!({})).unwrap();
    let change = compare(&api, &changed_api);
    let modified = |predicate: &dyn Fn(&Value) -> bool| modified_entities(&change, &changed_api).into_iter().any(predicate);
    assert!(modified(&|after| after["kind"] == "type"));
    assert!(modified(&|after| after["label"] == "Create"));

    let di = collect("dotnet-di", json!({"factoryMethod":"Services"})).unwrap();
    let registrations: Vec<_> = items(&di, "entities")
        .iter()
        .filter(|node| node["kind"] == "registration")
        .collect();
    assert_eq!(registrations.len(), 23);
    let registration_ids: Vec<_> = registrations.iter().filter_map(|node| node["id"].as_str()).collect();
    assert!(
        registration_ids
            .iter()
            .any(|id| id.ends_with(":unkeyed:registration:Fixture:Fixture.OtherMessage#2")),
        "a registration is identified by its binding, and a binding registered again by its occurrence: {registration_ids:?}"
    );
    for closed in ["Fixture.Message", "Fixture.OtherMessage"] {
        assert!(
            registration_ids
                .iter()
                .any(|id| id.contains(":registration:factory:") && id.contains(&format!("::Build<Fixture:{closed}>("))),
            "a closed generic factory is identified by its type arguments: {registration_ids:?}"
        );
    }
    let factories: Vec<_> = registrations
        .iter()
        .filter(|node| node["data"]["registrationKind"] == "factory")
        .collect();
    assert_eq!(factories.len(), 8);
    for factory in &factories {
        let written = factory.to_string();
        assert!(
            !["<>", "b__", "DisplayClass"].iter().any(|generated| written.contains(generated)),
            "a factory is named by its source, never by the names its compiler makes up: {written}"
        );
    }
    let factory_ids: Vec<_> = factories.iter().filter_map(|node| node["id"].as_str()).collect();
    for (suffix, shown) in [
        (
            ":unkeyed:registration:factory:Fixture:Fixture.Composition::Services:lambda",
            "lambda in Composition.Services",
        ),
        (
            ":unkeyed:registration:factory:Fixture:Fixture.Composition::Services:lambda#2",
            "lambda in Composition.Services #2",
        ),
        (
            ":System.String:factory:registration:factory:Fixture:Fixture.Composition::Services:lambda",
            "lambda in Composition.Services",
        ),
        (
            ":unkeyed:registration:factory:Fixture:Fixture.Composition::AddNamed:lambda",
            "lambda in Composition.AddNamed",
        ),
        (
            ":unkeyed:registration:factory:Fixture:Fixture.Composition::AddGeneric<Fixture:Fixture.OtherMessage>:lambda",
            "lambda in Composition.AddGeneric<OtherMessage>",
        ),
        (
            ":unkeyed:registration:factory:Fixture:Fixture.Registrar`1[Fixture:Fixture.Message]::Add:lambda",
            "lambda in Registrar<Message>.Add",
        ),
    ] {
        let factory = factories
            .iter()
            .find(|node| node["id"].as_str().is_some_and(|id| id.ends_with(suffix)))
            .unwrap_or_else(|| panic!("a lambda is its declaring member's and its occurrence there, {suffix}: {factory_ids:?}"));
        assert_eq!(factory["data"]["factory"], shown, "a factory reads as its source names it");
    }
    for closed in ["Message", "OtherMessage"] {
        assert!(
            factories
                .iter()
                .any(|node| node["data"]["factory"] == format!("Composition.Build<{closed}>")),
            "a named factory reads as C# names it: {factory_ids:?}"
        );
    }
    assert_eq!(
        registrations
            .iter()
            .filter(|node| node["data"]["keyed"].as_bool().unwrap_or(false) || node["data"]["keyed"].is_string())
            .count(),
        9
    );
    let services: Vec<_> = items(&di, "entities").iter().filter(|node| node["kind"] == "service").collect();
    let routes: Vec<_> = services
        .iter()
        .filter_map(|node| node["id"].as_str())
        .filter(|id| id.contains(":Fixture:Fixture.Route{"))
        .collect();
    assert!(
        routes.iter().any(|id| id.ends_with(
            r#":Fixture:Fixture.Route{"Instance":"System.Private.CoreLib:System.String:primary","Name":"System.Private.CoreLib:System.String:orders"}"#
        )),
        "a record key is identified by its fields: {routes:?}"
    );
    assert_eq!(routes.len(), 3, "unequal keys never share an identity: {routes:?}");
    let keys: Vec<_> = services.iter().filter_map(|node| node["data"]["key"].as_str()).collect();
    assert!(keys.contains(&r#""blue""#), "a string key reads as C# writes it: {keys:?}");
    assert!(
        keys.contains(&r#"Route { Instance = "primary", Name = "orders" }"#),
        "a record key reads as C# writes it, field by field: {keys:?}"
    );
    assert!(keys.contains(&r"'\n'"), "a character key is escaped as C# writes it: {keys:?}");
    assert!(keys.contains(&"42L"), "a number key keeps its type's suffix: {keys:?}");
    assert!(
        keys.contains(&"typeof(List<int>[])"),
        "a type key keeps its generic arguments and array rank: {keys:?}"
    );
    assert!(
        keys.contains(&"typeof(Dictionary<string, int>.KeyCollection)"),
        "a nested type key names the type that declares it, with its own arguments: {keys:?}"
    );
    assert_eq!(
        di["metadata"]["unidentifiedKeyedRegistrations"],
        json!([
            "Fixture:Fixture.IMessage keyed by Fixture:Fixture.CaseInsensitiveRoute",
            "Fixture:Fixture.IMessage keyed by Fixture:Fixture.OpaqueKey"
        ]),
        "a key without a stable identity skips only its own registration"
    );
    assert!(registrations.iter().any(|node| node["data"]["registrationKind"] == "instance"));
    assert!(registrations.iter().any(|node| {
        node["data"]["implementation"]
            .as_str()
            .is_some_and(|value| value.contains("Repository`1"))
    }));
    // Composition is only visible if constructor dependencies are resolved the way the container resolves them.
    let dependencies: Vec<_> = items(&di, "relationships")
        .iter()
        .filter(|edge| edge["kind"] == "dependsOn")
        .collect();
    let text = |value: &Value| value.as_str().unwrap_or("").to_owned();
    let greeter: Vec<_> = dependencies.iter().filter(|edge| text(&edge["from"]).contains("Greeter")).collect();
    assert_eq!(
        greeter.len(),
        5,
        "the greediest resolvable constructor wins and unregistered defaults are skipped"
    );
    assert!(greeter.iter().all(|edge| edge["confidence"] == "derived"));
    assert!(
        greeter
            .iter()
            .any(|edge| edge["data"]["parameter"] == "all" && edge["data"]["collection"] == true)
    );
    assert!(greeter.iter().any(|edge| edge["data"]["parameter"] == "message"
        && edge["data"]["collection"] == false
        && text(&edge["to"]).ends_with(":unkeyed")));
    assert!(
        greeter
            .iter()
            .any(|edge| edge["data"]["parameter"] == "blue" && text(&edge["to"]).contains("System.String:blue")),
        "keyed parameters resolve to the keyed service"
    );
    assert!(
        greeter
            .iter()
            .any(|edge| edge["data"]["parameter"] == "repository" && text(&edge["to"]).contains("IRepository`1")),
        "a closed generic parameter resolves to its open generic registration"
    );
    assert!(
        !greeter.iter().any(|edge| edge["data"]["parameter"] == "banner"),
        "an unregistered defaulted parameter is not a dependency"
    );
    assert!(
        !dependencies.iter().any(|edge| text(&edge["from"]).contains("Repository`1")),
        "an open generic implementation is not constructed"
    );
    let ids: std::collections::BTreeSet<_> = dependencies.iter().map(|edge| text(&edge["id"])).collect();
    assert_eq!(
        ids.len(),
        dependencies.len(),
        "repeated service types keep distinct edge identities"
    );
    let lifetime = collect("dotnet-di", json!({"factoryMethod":"Services","variant":"lifetime"})).unwrap();
    assert_eq!(
        status_count(&compare(&di, &lifetime), "modified"),
        1,
        "lifetime changes keep registration identity"
    );
    let audit = collect("dotnet-di", json!({"factoryMethod":"Services","variant":"audit"})).unwrap();
    let insertion = compare(&di, &audit);
    let relationships = |status: &str| -> Vec<String> {
        insertion["changes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|change| change["collection"] == "relationships" && change["status"] == status)
            .map(|change| change["id"].as_str().unwrap_or("").to_owned())
            .collect()
    };
    assert_eq!(
        relationships("modified"),
        Vec::<String>::new(),
        "a parameter inserted before the others changes no other dependency"
    );
    assert!(
        relationships("added")
            .iter()
            .any(|id| id.starts_with("edge:dependsOn:") && id.contains("Fixture.IAudit")),
        "the inserted parameter is one added dependency: {:?}",
        relationships("added")
    );
    assert!(modified_entities(&insertion, &audit).is_empty());
    let inserted = collect("dotnet-di", json!({"factoryMethod":"Services","variant":"inserted"})).unwrap();
    let registration = compare(&di, &inserted);
    assert!(
        modified_entities(&registration, &inserted).is_empty(),
        "a registration inserted in the middle shifts no other registration's identity"
    );
    assert_eq!(
        registration["changes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|change| change["collection"] == "entities" && change["status"] == "added")
            .count(),
        2,
        "the inserted registration and its implementation are the only entities added"
    );
    let asynchronous = collect("dotnet-di", json!({"factoryMethod":"AsyncServices"})).unwrap();
    assert_eq!(canonical(&di), canonical(&asynchronous));
    let parameterless = collect("dotnet-di", json!({"factoryMethod":"ParameterlessServices"})).unwrap();
    assert_eq!(count(&parameterless, "entities", "registration"), 1);
    // A function and a member added before the factories renumber every name the compiler makes up for them.
    let moved = root.join("Moved.cs");
    let compiled = fs::read_to_string(&moved).unwrap();
    let shifted = compiled.replace(
        "    public static IServiceCollection Services(JsonElement input)\n    {\n",
        "    public static Func<int> Shifted() => () => 1;\n\n    public static IServiceCollection Services(JsonElement input)\n    {\n        Func<int> shifted = () => 2;\n        _ = shifted();\n",
    );
    assert_ne!(compiled, shifted);
    fs::write(&moved, shifted).unwrap();
    let recompiled = collect("dotnet-di", json!({"factoryMethod":"Services"})).unwrap();
    fs::write(&moved, compiled).unwrap();
    let recompilation = compare(&di, &recompiled);
    assert!(
        recompilation["changes"].as_array().unwrap().is_empty(),
        "recompiling unchanged registrations changes none of them: {:#}",
        recompilation["changes"]
    );

    let schema = collect("efcore-schema", json!({"factoryMethod":"Database"})).unwrap();
    assert_eq!(count(&schema, "entities", "table"), 2);
    assert!(
        items(&schema, "entities")
            .iter()
            .filter(|node| node["kind"] == "column")
            .all(|node| node["data"]["type"].is_string())
    );
    assert_eq!(count(&schema, "entities", "primary-key"), 2);
    assert!(count(&schema, "entities", "check-constraint") > 0);
    assert!(count(&schema, "entities", "index") > 0);
    assert_eq!(count(&schema, "relationships", "relation"), 1);
    assert_eq!(
        canonical(&schema),
        canonical(&collect("efcore-schema", json!({"factoryMethod":"Model"})).unwrap())
    );
    let changed = collect("efcore-schema", json!({"factoryMethod":"Database","variant":"schema"})).unwrap();
    let diff = compare(&schema, &changed);
    assert!(status_count(&diff, "added") >= 1 && status_count(&diff, "modified") >= 3);
    assert!(
        items(&changed, "entities")
            .iter()
            .any(|node| node["kind"] == "column" && node["label"] == "email")
    );
    assert_eq!(
        items(&changed, "relationships")
            .iter()
            .find(|edge| edge["kind"] == "relation")
            .unwrap()["data"]["onDelete"],
        "Restrict"
    );
    let error = collect("dotnet-di", json!({"factoryMethod":"Database"})).unwrap_err();
    assert!(format!("{error:#}").contains("Factory must return IServiceCollection"), "{error:#}");
    assert!(
        !fs::read_dir(root).unwrap().any(|entry| {
            let name = entry.unwrap().file_name();
            name == "bin" || name == "obj"
        }),
        "target stays free of build artifacts"
    );
    assert_eq!(
        cached(),
        primed,
        "extraction downloads no packages: the prebuilt helper is never restored"
    );
}

#[test]
fn native_nuget_restores_package_references_and_collects_actual_resolved_assets() {
    if !selected(&["PROJECTIONS_NATIVE_ECOSYSTEMS"]) {
        return;
    }
    let scratch = Scratch::new();
    let root = &scratch.0;
    fs::write(
        root.join("NativeNuget.csproj"),
        r#"<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
  <ItemGroup><PackageReference Include="Microsoft.Extensions.DependencyInjection" Version="8.0.1" /></ItemGroup>
</Project>
"#,
    )
    .unwrap();
    let mut restore = tool_command(&tool("PROJECTIONS_DOTNET_EXECUTABLE", "dotnet"), root, &ECOSYSTEM_ENVIRONMENT);
    restore
        .args([
            "restore",
            "NativeNuget.csproj",
            "--ignore-failed-sources",
            "--source",
            "https://packagefeedproxy.microsoft.io/nuget/v3/index.json",
            "-p:NuGetAudit=false",
            "--verbosity",
            "quiet",
        ])
        .env("DOTNET_CLI_HOME", root.join(".dotnet"))
        .env("DOTNET_SKIP_FIRST_TIME_EXPERIENCE", "1")
        .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
        .env("DOTNET_NOLOGO", "1")
        .envs(FIRST_RUN);
    if let Ok(packages) = std::env::var("NUGET_PACKAGES") {
        restore.env("NUGET_PACKAGES", packages);
    }
    succeed(&mut restore);
    let state = collect(
        root,
        &ecosystem("nuget-dependencies", json!({"assetsPaths":["obj/project.assets.json"]})),
        false,
    )
    .unwrap();
    assert_eq!(state["schema"], "graph/v0");
    let find = |label: &str| {
        items(&state, "entities")
            .iter()
            .find(|node| node["label"] == label)
            .unwrap_or_else(|| panic!("Missing {label}"))
    };
    assert_eq!(find("NativeNuget")["kind"], "project");
    assert_eq!(find("net8.0")["kind"], "target-framework");
    let direct = find("Microsoft.Extensions.DependencyInjection");
    let transitive = find("Microsoft.Extensions.DependencyInjection.Abstractions");
    assert_eq!(direct["data"]["version"], "8.0.1");
    assert!(transitive["data"]["version"].as_str().unwrap().starts_with("8."));
    assert!(
        items(&state, "relationships")
            .iter()
            .any(|edge| edge["kind"] == "direct-dependency" && edge["to"] == direct["id"])
    );
    assert!(
        items(&state, "relationships")
            .iter()
            .any(|edge| edge["kind"] == "depends-on" && edge["from"] == direct["id"] && edge["to"] == transitive["id"])
    );
    assert!(!state.to_string().contains(root.to_str().unwrap()));
}

/// A solution with a Windows-only WPF project restores on every operating system,
/// beside an ordinary project, rather than failing with NETSDK1100 off Windows.
#[test]
fn native_nuget_restores_a_windows_only_project_on_any_operating_system() {
    if !selected(&["PROJECTIONS_NATIVE_ECOSYSTEMS"]) {
        return;
    }
    let scratch = Scratch::new();
    let root = &scratch.0;
    let files = [
        (
            "Fixture.slnx",
            "<Solution>\n  <Project Path=\"src/Lib/Lib.csproj\" />\n  <Project Path=\"src/Wpf/Wpf.csproj\" />\n</Solution>\n",
        ),
        (
            "nuget.config",
            "<configuration><packageSources><clear /><add key=\"proxy\" value=\"https://packagefeedproxy.microsoft.io/nuget/v3/index.json\" /></packageSources><auditSources><clear /></auditSources></configuration>\n",
        ),
        (
            "src/Lib/Lib.csproj",
            r#"<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
  <ItemGroup><PackageReference Include="Microsoft.Extensions.DependencyInjection.Abstractions" Version="8.0.1" /></ItemGroup>
</Project>
"#,
        ),
        (
            "src/Wpf/Wpf.csproj",
            r#"<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0-windows</TargetFramework><UseWPF>true</UseWPF></PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.Extensions.DependencyInjection.Abstractions" Version="8.0.1" />
    <ProjectReference Include="../Lib/Lib.csproj" />
  </ItemGroup>
</Project>
"#,
        ),
    ];
    for (file, text) in files {
        let file = root.join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    let dotnet = tool("PROJECTIONS_DOTNET_EXECUTABLE", "dotnet");
    let state = collect(root, &ecosystem("nuget-dependencies", json!({"dotnet": dotnet})), true).unwrap();
    let has = |kind: &str, label: &str, target: Option<&str>| {
        items(&state, "entities")
            .iter()
            .any(|node| node["kind"] == kind && node["label"] == label && target.is_none_or(|target| node["data"]["target"] == target))
    };
    assert!(has("project", "Lib", None) && has("project", "Wpf", None), "{state}");
    // Assets v4 name the target by its alias, v3 by its normalized framework.
    let windows = ["net8.0-windows", "net8.0-windows7.0"]
        .into_iter()
        .find(|target| has("target-framework", target, None))
        .unwrap_or_else(|| panic!("Missing the Windows target: {state}"));
    // The Windows-only project's own references were read, not only the ordinary project's.
    assert!(has("project-reference", "Lib", Some(windows)), "{state}");
    assert!(
        has("package", "Microsoft.Extensions.DependencyInjection.Abstractions", Some(windows)),
        "{state}"
    );
    let limitations = state["metadata"]["limitations"].as_array().unwrap();
    assert!(
        limitations
            .iter()
            .all(|limitation| !limitation.as_str().unwrap().starts_with("Skipped")),
        "{limitations:?}"
    );
}

/// Function pointer overloads retain distinct symbol and containment IDs regardless of declaration order.
#[test]
fn native_dotnet_function_pointer_overloads_keep_stable_ids() {
    if !selected(&["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]) {
        return;
    }
    let dotnet = tool("PROJECTIONS_DOTNET_EXECUTABLE", "dotnet");
    publish_dotnet_helper(&dotnet);
    let scratch = Scratch::new();
    let root = &scratch.0.join("repository");
    fs::create_dir_all(root).unwrap();
    let project = |framework: &str| {
        fs::write(
            root.join("Pointers.csproj"),
            format!(r#"<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>{framework}<LangVersion>11</LangVersion><AllowUnsafeBlocks>true</AllowUnsafeBlocks></PropertyGroup></Project>"#),
        ).unwrap();
    };
    project("<TargetFrameworks>net8.0;netstandard2.1</TargetFrameworks>");
    let packages = prime_nuget_packages(&dotnet, &scratch.0, root, &["Pointers.csproj"]);
    project("<TargetFramework>net8.0</TargetFramework>");
    let mut values = std::collections::BTreeMap::new();
    for name in ["HOME", "TMPDIR", "DOTNET_ROOT", "DOTNET_ROLL_FORWARD"] {
        if let Ok(value) = std::env::var(name) {
            values.insert(name.to_owned(), value);
        }
    }
    values.insert("NUGET_PACKAGES".to_owned(), packages.display().to_string());
    let runner = crate::support::runner(root.to_owned(), true)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .with_variables(values);
    let d = definition(
        "dotnet-public-api",
        json!({"project":"Pointers.csproj","dotnet":dotnet}),
        json!({"timeoutMs":300000,"network":false,"environment":["HOME","TMPDIR","NUGET_PACKAGES","DOTNET_ROOT","DOTNET_ROLL_FORWARD"]}),
    );
    let read = |members: &str| {
        fs::write(
            root.join("Api.cs"),
            format!("using System.Collections.Generic; public unsafe class Api {{ {members} }}"),
        )
        .unwrap();
        let api = captured(root, &d, &runner).unwrap();
        for field in ["entities", "relationships"] {
            let rows = items(&api, field);
            let ids = rows
                .iter()
                .map(|row| row["id"].as_str().unwrap())
                .collect::<std::collections::BTreeSet<_>>();
            assert_eq!(rows.len(), ids.len());
        }
        assert_eq!(items(&api, "relationships").len() + 1, items(&api, "entities").len());
        items(&api, "entities")
            .iter()
            .map(|row| (row["id"].as_str().unwrap().to_owned(), row["data"]["signature"].clone()))
            .collect::<std::collections::BTreeMap<_, _>>()
    };
    let overloads = |convention: &str| {
        let fp = format!("delegate* unmanaged[{convention}]<int, void>");
        format!(
            "public void Direct({fp} p) {{}}
             public void Array({fp}[] p) {{}}
             public void Ptr({fp}* p) {{}}
             public int this[{fp} p] => 1;
             public int this[{fp}[] p] => 1;
             public int this[{fp}* p] => 1;
             public static explicit operator {fp}(Api c) => null;
             public static explicit operator {fp}[](Api c) => null;
             public static explicit operator Api({fp} p) => null;
             public void Multi(delegate*<void> first, int n, {fp}[] p) {{}}"
        )
    };
    let c = overloads("Cdecl");
    let s = overloads("Stdcall");
    let both = read(&format!("{c} {s}"));
    assert_eq!(both.len(), 23); // assembly, class, default constructor and ten overload pairs
    // Preserve the exact v2 ID for direct parameters.
    assert!(
        both.contains_key("api:Pointers:M:Api.Direct()|fp0:delegate%2A%20unmanaged%5BCdecl%5D%3CSystem.Int32%2C%20System.Void%3E"),
        "{both:?}"
    );
    assert_eq!(both, read(&format!("{s} {c}")));
    let renamed = format!("{s} {c}")
        .replace(" p)", " callback)")
        .replace(" p]", " callback]")
        .replace(" c)", " value)");
    assert!(both.keys().eq(read(&renamed).keys()));
    let single = read(&c);
    assert_eq!(single.len(), 13);
    let direct = "delegate%2A%3CSystem.Void%3E";
    let cdecl = "delegate%2A%20unmanaged%5BCdecl%5D%3CSystem.Int32%2C%20System.Void%3E";
    let multi = format!("|fp0:{direct}|fp2:{cdecl}%5B%5D");
    assert!(single.keys().any(|id| id.contains(".Multi(") && id.ends_with(&multi)));
    for (id, signature) in single {
        assert_eq!(both.get(&id), Some(&signature));
    }
    // Arrays (not bare function pointers) are legal generic arguments. Inner
    // has no arguments of its own: the pointer lives on its containing type.
    let wrapped = |convention: &str| {
        let fp = format!("delegate* unmanaged[{convention}]<int, void>");
        format!(
            "public Api(List<{fp}[]> p) {{}}
             public Api({fp}[] p) {{}}
             public void InList(List<{fp}[]> p) {{}}
             public void InSpan(System.Span<{fp}[]> p) {{}}
             public void InTuple(({fp}[], int) p) {{}}
             public void NullableTuple(({fp}[], int)? p) {{}}
             public void Inner(Box<{fp}[]>.Inner p) {{}}
             public void Lists(List<{fp}[]>[] p) {{}}
             public void Deep(Dictionary<string, (int, List<{fp}*[]>)> p) {{}}
             public int this[List<{fp}[]> p] => 1;
             public static Api operator +(Api c, List<{fp}[]> p) => c;
             public static explicit operator List<{fp}[]>(Api c) => null;
             public static explicit operator Api(List<{fp}[]> p) => null;"
        )
    };
    let box_type = "public class Box<T> { public class Inner {} }";
    let generic = read(&format!("{box_type} {} {}", wrapped("Cdecl"), wrapped("Stdcall")));
    assert_eq!(generic.len(), 6 + 2 * 13); // assembly, Api, Box, Inner and two default constructors
    assert_eq!(generic.keys().filter(|id| id.contains("|fp")).count(), 26);
    assert_eq!(generic, read(&format!("{box_type} {} {}", wrapped("Stdcall"), wrapped("Cdecl"))));
    for (id, signature) in read(&format!("{box_type} {}", wrapped("Cdecl"))) {
        assert_eq!(generic.get(&id), Some(&signature));
    }

    // The first T belongs to the class, the second to the method (CS0693).
    let shadow = read(
        "public void Alias(delegate*<dynamic, void>[] p) {}
         public void TupleNames(delegate*<(int a, int b), void>[] p) {}
         public void Convention(delegate* unmanaged[Cdecl, SuppressGCTransition, SuppressGCTransition]<int, void>[] p) {}
         public class Shadow<T> {
             public void M<U>(delegate*<T, void> p) {}
             public void M<T>(delegate*<T, void> p) {}
             public void N<A, B>(delegate*<A, void>[] p) {}
             public void N<A, B>(delegate*<B, void>[] p) {}
         }",
    );
    let distinct = read(
        "public void Alias(delegate*<object, void>[] p) {}
         public void TupleNames(delegate*<(int x, int y), void>[] p) {}
         public void Convention(delegate* unmanaged[SuppressGCTransition, Cdecl]<int, void>[] p) {}
         public class Shadow<X> {
             public void M<Y>(delegate*<Y, void> callback) {}
             public void M<Y>(delegate*<X, void> callback) {}
             public void N<U, V>(delegate*<V, void>[] callback) {}
             public void N<U, V>(delegate*<U, void>[] callback) {}
         }",
    );
    assert_eq!(shadow.keys().filter(|id| id.contains("|fp0:")).count(), 7);
    assert!(shadow.keys().eq(distinct.keys()));
    // Equal key sets alone cannot detect swapping the overloads' identities.
    let nested = read(
        "public class Outer<A, B> { public class Mid { public class Inner<C> {
             public void M<X, Y>(delegate*<A, void> p) {}
             public void M<X, Y>(delegate*<B, void> p) {}
             public void M<X, Y>(delegate*<C, void> p) {}
             public void M<X, Y>(delegate*<X, void> p) {}
             public void M<X, Y>(delegate*<Y, void> p) {}
         } } }
         public void Call(delegate* unmanaged[Cdecl]<void> p) {}
         public void Call(delegate* unmanaged[Cdecl, Cdecl]<void> p) {}",
    );
    for (name, ordinal) in [("A", "%600"), ("B", "%601"), ("C", "%602"), ("X", "%60%600"), ("Y", "%60%601")] {
        let id = format!("api:Pointers:M:Api.Outer`2.Mid.Inner`1.M``2()|fp0:delegate%2A%3C{ordinal}%2C%20System.Void%3E");
        assert!(
            nested[&id].as_str().unwrap().contains(&format!("delegate*<{name}, System.Void>")),
            "{id}"
        );
    }
    assert_eq!(nested.keys().filter(|id| id.contains(".Call(")).count(), 2);

    let controls = read(
        "public void Plain(int[] p) {}
         public void Pointer(int* p) {}
         public void ListArg(List<int[]> p) {}
         public int this[int n] => n;
         public delegate*<void> Get() => null;
         public delegate*<void> Property => null;
         public delegate*<void> Field;
         public void Nested(int n, delegate*<void>*[,] p) {}
         public static implicit operator delegate*<void>[](Api c) => null;
         public static explicit operator int(Api c) => 0;",
    );
    assert!(controls.contains_key("api:Pointers:M:Api.Plain(System.Int32[])"));
    assert!(controls.contains_key("api:Pointers:M:Api.op_Explicit(Api)~System.Int32"));
    assert!(controls.contains_key("api:Pointers:M:Api.Pointer(System.Int32*)"));
    assert!(controls.contains_key("api:Pointers:P:Api.Item(System.Int32)"));
    assert!(controls.contains_key("api:Pointers:M:Api.Get"));
    assert!(controls.contains_key("api:Pointers:P:Api.Property"));
    assert!(controls.contains_key("api:Pointers:F:Api.Field"));
    assert_eq!(controls.keys().filter(|id| id.contains("|fp")).count(), 2);
    let nested = format!("|fp1:{direct}%2A%5B%2C%5D");
    let returned = format!("|fpReturn:{direct}%5B%5D");
    assert!(controls.keys().any(|id| id.contains("Nested(") && id.ends_with(&nested)));
    assert!(controls.keys().any(|id| id.contains("op_Implicit(") && id.ends_with(&returned)));

    // Earlier reference assemblies preserve native integer aliases in Roslyn display text.
    let aliases = "public void M(delegate*<nint, nuint, void>[] p) {}";
    let modern = read(aliases);
    project("<TargetFramework>netstandard2.1</TargetFramework>");
    let legacy = read(aliases);
    let explicit = read("public void M(delegate*<System.IntPtr, System.UIntPtr, void>[] p) {}");
    assert!(legacy.keys().eq(explicit.keys()));
    assert!(modern.keys().eq(legacy.keys()));
}

/// A Windows-only WPF project's public API is read on every operating system, its
/// build retried with EnableWindowsTargeting where the SDK refuses it (NETSDK1100).
#[test]
fn native_dotnet_public_api_of_a_windows_only_project_on_any_operating_system() {
    if !selected(&["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]) {
        return;
    }
    let dotnet = tool("PROJECTIONS_DOTNET_EXECUTABLE", "dotnet");
    publish_dotnet_helper(&dotnet);
    let scratch = Scratch::new();
    let root = &scratch.0;
    let files = [
        (
            "Fixture.slnx",
            "<Solution>\n  <Project Path=\"src/Lib/Lib.csproj\" />\n  <Project Path=\"src/Wpf/Wpf.csproj\" />\n</Solution>\n",
        ),
        (
            "nuget.config",
            "<configuration><packageSources><clear /><add key=\"proxy\" value=\"https://packagefeedproxy.microsoft.io/nuget/v3/index.json\" /></packageSources><auditSources><clear /></auditSources></configuration>\n",
        ),
        (
            "src/Lib/Lib.csproj",
            "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n",
        ),
        (
            "src/Lib/Greeting.cs",
            "namespace Lib;\n\npublic static class Greeting\n{\n    public static string Hello => \"Hello\";\n}\n",
        ),
        (
            "src/Wpf/Wpf.csproj",
            r#"<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0-windows</TargetFramework><UseWPF>true</UseWPF><Nullable>enable</Nullable></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Lib/Lib.csproj" /></ItemGroup>
</Project>
"#,
        ),
        (
            "src/Wpf/MainWindow.xaml",
            "<Window x:Class=\"Wpf.MainWindow\" xmlns=\"http://schemas.microsoft.com/winfx/2006/xaml/presentation\" xmlns:x=\"http://schemas.microsoft.com/winfx/2006/xaml\"><Grid /></Window>\n",
        ),
        (
            "src/Wpf/MainWindow.xaml.cs",
            "namespace Wpf;\n\npublic partial class MainWindow : System.Windows.Window\n{\n    public MainWindow() => InitializeComponent();\n\n    public string Greeting => Lib.Greeting.Hello;\n}\n",
        ),
    ];
    for (file, text) in files {
        let file = root.join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    let mut values = std::collections::BTreeMap::new();
    for name in ["HOME", "TMPDIR", "DOTNET_ROOT", "DOTNET_ROLL_FORWARD", "NUGET_PACKAGES"] {
        if let Ok(value) = std::env::var(name) {
            values.insert(name.to_owned(), value);
        }
    }
    let runner = crate::support::runner(root.to_owned(), true)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .with_variables(values);
    let d = definition(
        "dotnet-public-api",
        json!({"project":"src/Wpf/Wpf.csproj","dotnet":dotnet}),
        json!({"timeoutMs":300000,"network":true,"environment":["HOME","TMPDIR","NUGET_PACKAGES","DOTNET_ROOT","DOTNET_ROLL_FORWARD"]}),
    );
    let api = captured(root, &d, &runner).unwrap();
    let signatures = items(&api, "entities")
        .iter()
        .filter_map(|node| node["data"]["signature"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(signatures.contains("MainWindow"), "{signatures}");
    assert!(signatures.contains("Greeting"), "{signatures}");
    let limitations = api["metadata"]["limitations"].as_array().cloned().unwrap_or_default();
    assert!(
        limitations
            .iter()
            .all(|limitation| !limitation.as_str().unwrap().starts_with("Skipped")),
        "{limitations:?}"
    );
}

/// The api-compatibility comparator's classification of every change between two
/// real builds of a small library, with contract facts from the SDK's Roslyn.
#[test]
fn native_dotnet_api_compatibility_reproduces_apicompat_rules() {
    if !selected(&["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]) {
        return;
    }
    let dotnet = tool("PROJECTIONS_DOTNET_EXECUTABLE", "dotnet");
    publish_dotnet_helper(&dotnet);
    let scratch = Scratch::new();
    let root = &scratch.0.join("repository");
    let fixture = fixtures("dotnet-public-api").join("compatibility");
    copy(&fixture.join("before"), root, &["bin", "obj"]);
    let packages = prime_nuget_packages(&dotnet, &scratch.0, root, &["Payments.csproj"]);
    let runner = crate::support::runner(root.to_owned(), true).with_executable(env!("CARGO_BIN_EXE_projections"));
    let mut values = std::collections::BTreeMap::from([("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned())]);
    for name in ["HOME", "TMPDIR", "DOTNET_ROOT", "DOTNET_ROLL_FORWARD"] {
        if let Ok(value) = std::env::var(name) {
            values.insert(name.to_owned(), value);
        }
    }
    let host = runner.clone().with_variables(values);
    let collect = || {
        let d = definition(
            "dotnet-public-api",
            json!({"project":"Payments.csproj","dotnet":dotnet}),
            json!({"timeoutMs":300000,"network":false,"environment":["HOME","TMPDIR","NUGET_PACKAGES","DOTNET_ROOT","DOTNET_ROLL_FORWARD"]}),
        );
        captured(root, &d, &host).unwrap()
    };
    let before = collect();
    assert_eq!(before["metadata"]["ecosystem"], "dotnet");
    fs::copy(fixture.join("after/Payments.cs"), root.join("Payments.cs")).unwrap();
    let after = collect();
    let card = items(&before, "entities").iter().find(|entity| entity["label"] == "Card").unwrap();
    assert_eq!(
        card["data"]["contract"]["supertypes"],
        json!([{"relation": "extends", "type": "Payments.PaymentMethod"}])
    );
    assert_eq!(card["data"]["contract"].get("sealed"), None);

    let comparison = api_compatibility(&before, &after);
    let classification = &comparison["metadata"]["compatibility"];
    assert_eq!(classification["ecosystem"], "dotnet");
    let verdicts = verdicts(&comparison, &before, &after);
    for (label, level, rule) in [
        ("ChargeAsync", "breaking", "CP0006"),
        ("Name", "additive", "added"),
        ("Kind", "breaking", "CP0005"),
        ("Card", "breaking", "CP0009"),
        ("Number", "breaking", "accessor"),
        ("Failed", "breaking", "CP0011"),
        ("Refunded", "additive", "added"),
        ("MaxRetries", "breaking", "constant-value"),
        ("Pay", "breaking", "CP0017"),
        ("Refund", "breaking", "removed"),
        ("PayAsync", "additive", "added"),
        ("Wallet", "additive", "added"),
        ("Currency", "additive", "added"),
        ("Id", "compatible", "annotations"),
    ] {
        assert!(
            verdicts
                .iter()
                .any(|(found, found_level, rules)| found == label && found_level == level && rules.contains(&rule.to_owned())),
            "{label} is not {level} by {rule}: {verdicts:#?}"
        );
    }
    assert!(
        !verdicts.iter().any(|(_, level, _)| level == "unknown"),
        "every change is classified: {verdicts:#?}"
    );
    // Card.Kind overrides the new abstract member: an addition to a sealed type.
    assert!(verdicts.iter().any(|(label, level, _)| label == "Kind" && level == "additive"));

    // ApiCompat itself, the tool behind package validation, when PROJECTIONS_APICOMPAT=1
    // allows installing it (pinned) into a scratch tool path. Its findings, with the
    // two opt-in rules the comparator also applies, must be exactly the breaking
    // changes, except two it doesn't report: a constant's value (beyond ApiCompat)
    // and an enum member's value (CP0011, documented but not reported by this version).
    if std::env::var("PROJECTIONS_APICOMPAT").as_deref() != Ok("1") {
        eprintln!("PROJECTIONS_APICOMPAT is not 1; skipping the ApiCompat cross-check");
        return;
    }
    let names = ["HOME", "TMPDIR", "DOTNET_ROOT"];
    let tools = scratch.0.join("tools");
    succeed(
        tool_command(&dotnet, &scratch.0, &names)
            .args(["tool", "install", "--tool-path"])
            .arg(&tools)
            .args(["Microsoft.DotNet.ApiCompat.Tool", "--version", APICOMPAT_VERSION]),
    );
    let assembly = |side: &str| {
        let directory = scratch.0.join(format!("apicompat-{side}"));
        copy(&fixture.join(side), &directory, &["bin", "obj"]);
        succeed(
            tool_command(&dotnet, &directory, &names)
                .args(["build", "-c", "Release", "-o", "out", "-nologo", "-v", "q"])
                .env("NUGET_PACKAGES", &packages),
        );
        directory.join("out/Payments.dll")
    };
    let (left, right) = (assembly("before"), assembly("after"));
    let output = tool_command(&tools.join("apicompat").to_string_lossy(), &scratch.0, &names)
        .arg("-l")
        .arg(&left)
        .arg("-r")
        .arg(&right)
        .args(["--enable-rule-attributes-must-match", "--enable-rule-cannot-change-parameter-name"])
        .output()
        .unwrap();
    let report = String::from_utf8_lossy(&output.stdout).into_owned() + &String::from_utf8_lossy(&output.stderr);
    let mut reported: Vec<String> = report
        .lines()
        .filter(|line| line.starts_with("CP"))
        .map(|line| {
            let named = line.split('\'').nth(1).unwrap();
            let path = named.split('(').next().unwrap().rsplit(' ').next().unwrap();
            let segments: Vec<&str> = path.split('.').collect();
            let last = segments[segments.len() - 1];
            // An accessor is reported by its own name; the declaration is its property or event.
            if matches!(last, "get" | "set" | "init" | "add" | "remove") {
                segments[segments.len() - 2].to_owned()
            } else {
                last.to_owned()
            }
        })
        .chain(["Failed".to_owned(), "MaxRetries".to_owned()])
        .collect();
    reported.sort();
    reported.dedup();
    let mut breaking: Vec<String> = verdicts
        .iter()
        .filter(|(_, level, _)| level == "breaking")
        .map(|(label, ..)| label.clone())
        .collect();
    breaking.sort();
    breaking.dedup();
    assert_eq!(reported, breaking, "{report}");
}

/// The consumer harness: every change in dotnet-public-api's `tests/fixtures/consumers`, met by consumers that use it
/// the ways code can. Each consumer is compiled against revision A and run; run again with B's assemblies in place of
/// A's, without recompiling, where an exception is a binary break; and compiled against B, where an error in its file
/// is a source break. What they observe, recorded in `cases.json`, is the evidence for each change's classification:
/// it must still hold, `api-compatibility` must classify each change as recorded, never with fewer break kinds than
/// its consumers observe, and with more only where `cases.json` says why.
#[test]
fn native_dotnet_consumers_observe_each_compatibility_classification() {
    if !selected(&["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]) {
        return;
    }
    let dotnet = tool("PROJECTIONS_DOTNET_EXECUTABLE", "dotnet");
    publish_dotnet_helper(&dotnet);
    let scratch = Scratch::new();
    let fixture = fixtures("dotnet-public-api").join("consumers");
    let cases: Value = serde_json::from_str(&fs::read_to_string(fixture.join("cases.json")).unwrap()).unwrap();
    let projects = ["Lib/Lib.csproj", "Legacy/Legacy.csproj"];
    let root = &scratch.0.join("repository");
    copy(&fixture.join("before"), root, &["bin", "obj"]);
    let packages = prime_nuget_packages(&dotnet, &scratch.0, root, &projects);
    let offline = fs::read_to_string(root.join("nuget.config")).unwrap();
    let names = ["HOME", "TMPDIR", "DOTNET_ROOT", "DOTNET_ROLL_FORWARD"];
    let sdk = |directory: &Path| {
        let mut command = tool_command(&dotnet, directory, &names);
        command
            .env("NUGET_PACKAGES", &packages)
            .env("DOTNET_CLI_HOME", scratch.0.join("home"))
            .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
            .env("DOTNET_NOLOGO", "1")
            .envs(FIRST_RUN);
        command
    };
    let build = [
        "-c",
        "Release",
        "-nologo",
        "-v",
        "q",
        "--disable-build-servers",
        "-p:UseSharedCompilation=false",
    ];
    // A copy of a fixture directory that restores only from the primed packages.
    let offline_copy = |source: &str, name: &str| {
        let directory = scratch.0.join(name);
        copy(&fixture.join(source), &directory, &["bin", "obj"]);
        fs::write(directory.join("nuget.config"), &offline).unwrap();
        directory
    };
    let assemblies = |side: &str| {
        let sources = offline_copy(side, &format!("{side}-sources"));
        let out = scratch.0.join(format!("{side}-assemblies"));
        for project in projects {
            succeed(sdk(&sources).args(["build", project, "-o"]).arg(&out).args(build));
        }
        out
    };
    let (a, b) = (assemblies("before"), assemblies("after"));
    // The errors of compiling a consumer against `libraries`, each as the compiler reports it.
    let compile = |consumer: &Path, libraries: &Path| {
        let output = sdk(consumer)
            .args(["build", "-o", "out"])
            .args(build)
            .arg(format!("-p:Libraries={}", libraries.display()))
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&output.stdout).into_owned() + &String::from_utf8_lossy(&output.stderr);
        let errors: std::collections::BTreeSet<String> = text
            .lines()
            .filter(|line| line.contains(": error "))
            .map(|line| line.split(" [").next().unwrap().trim().to_owned())
            .collect();
        assert_eq!(output.status.success(), errors.is_empty(), "{text}");
        errors
    };
    // Each consumer's outcome: `pass`, or the exception that stopped it.
    let run = |consumer: &Path| {
        let output = sdk(consumer).arg(consumer.join("out/Consumer.dll")).output().unwrap();
        let text = String::from_utf8_lossy(&output.stdout).into_owned();
        assert!(output.status.success(), "{text}\n{}", String::from_utf8_lossy(&output.stderr));
        text.lines()
            .map(|line| {
                let (consumer, outcome) = line.split_once(' ').unwrap();
                (consumer.to_owned(), outcome.to_owned())
            })
            .collect::<std::collections::BTreeMap<_, _>>()
    };

    let compiled = offline_copy("consumer", "consumer-a");
    assert_eq!(
        compile(&compiled, &a),
        std::collections::BTreeSet::new(),
        "every consumer compiles against A"
    );
    let consumers = run(&compiled);
    assert!(
        consumers.values().all(|outcome| outcome == "pass"),
        "every consumer runs against A: {consumers:#?}"
    );
    for assembly in ["Lib.dll", "Legacy.dll"] {
        fs::copy(b.join(assembly), compiled.join("out").join(assembly)).unwrap();
    }
    let binary: std::collections::BTreeMap<_, _> = run(&compiled).into_iter().filter(|(_, outcome)| outcome != "pass").collect();
    // Once a declaration fails (an override, say), the compiler can stop before binding method bodies, so a
    // consumer that fails is set aside and the others compiled again, until none fails.
    let recompiled = offline_copy("consumer", "consumer-b");
    let file = Regex::new(r"[/\\]Cases[/\\](\w+)\.cs\(").unwrap();
    let mut source = std::collections::BTreeMap::<String, Vec<String>>::new();
    loop {
        let errors = compile(&recompiled, &b);
        if errors.is_empty() {
            break;
        }
        for error in errors {
            let consumer = file
                .captures(&error)
                .unwrap_or_else(|| panic!("an error outside the consumers: {error}"))[1]
                .to_owned();
            let _ = fs::remove_file(recompiled.join("Cases").join(format!("{consumer}.cs")));
            source.entry(consumer).or_default().push(error);
        }
    }

    let mut values = std::collections::BTreeMap::from([("NUGET_PACKAGES".to_owned(), packages.to_string_lossy().into_owned())]);
    for name in names {
        if let Ok(value) = std::env::var(name) {
            values.insert(name.to_owned(), value);
        }
    }
    let host = crate::support::runner(root.to_owned(), true)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .with_variables(values);
    let extract = || {
        projects.map(|project| {
            let d = definition(
                "dotnet-public-api",
                json!({"project":project,"dotnet":dotnet}),
                json!({"timeoutMs":300000,"network":false,"environment":["HOME","TMPDIR","NUGET_PACKAGES","DOTNET_ROOT","DOTNET_ROLL_FORWARD"]}),
            );
            captured(root, &d, &host).unwrap()
        })
    };
    let before = extract();
    copy(&fixture.join("after"), root, &["bin", "obj"]);
    let after = extract();
    // Classification can also recover legacy storage from the printed signature.
    // Check the extractor independently, including readonly storage vs a readonly referent.
    for (state, id, kind, frozen) in [
        (&before[0], "api:Lib:F:Lib.RefSwap.F", Some("ref readonly"), false),
        (&after[0], "api:Lib:F:Lib.RefSwap.F", Some("ref"), true),
        (&after[0], "api:Lib:F:Lib.RefToValue.F", None, false),
    ] {
        let field = items(state, "entities").iter().find(|e| e["id"] == id).unwrap();
        let contract = &field["data"]["contract"];
        assert_eq!(contract["native"].get("fieldRefKind").cloned(), kind.map(Value::from), "{id}");
        assert_eq!(contract["readonly"] == true, frozen, "{id}");
    }
    let mut classified = std::collections::BTreeMap::new();
    for (before, after) in before.iter().zip(&after) {
        let comparison = api_compatibility(before, after);
        for change in items(&comparison, "changes")
            .iter()
            .filter(|change| change["collection"] == "entities")
        {
            let id = change["id"].as_str().unwrap();
            classified.insert(id.to_owned(), comparison["metadata"]["compatibility"]["changes"][id].clone());
        }
    }

    let kinds = |list: &Value| -> std::collections::BTreeSet<String> {
        list.as_array()
            .unwrap()
            .iter()
            .map(|kind| kind.as_str().unwrap().to_owned())
            .collect()
    };
    let mut met = std::collections::BTreeSet::new();
    for case in items(&cases, "changes") {
        let id = case["id"].as_str().unwrap();
        let found = classified.remove(id).unwrap_or_else(|| panic!("{id} is not a change"));
        let mut rules: Vec<_> = items(&found, "findings").iter().map(|f| f["rule"].as_str().unwrap()).collect();
        rules.sort_unstable();
        rules.dedup();
        let expected = &case["classification"];
        assert_eq!(
            (&found["level"], kinds(found.get("kinds").unwrap_or(&json!([]))), json!(rules)),
            (&expected["level"], kinds(&expected["kinds"]), expected["rules"].clone()),
            "{id}: {found:#}"
        );
        let mut observed = std::collections::BTreeSet::new();
        for (consumer, recorded) in case["consumers"].as_object().unwrap() {
            met.insert(consumer.clone());
            let saw: std::collections::BTreeSet<String> =
                [("binary", binary.contains_key(consumer)), ("source", source.contains_key(consumer))]
                    .into_iter()
                    .filter(|(_, broke)| *broke)
                    .map(|(kind, _)| kind.to_owned())
                    .collect();
            assert_eq!(
                saw,
                kinds(recorded),
                "{consumer} of {id}: binary {:?}, source {:?}",
                binary.get(consumer),
                source.get(consumer)
            );
            observed.extend(saw);
        }
        let claimed = kinds(&expected["kinds"]);
        assert!(
            observed.is_subset(&claimed),
            "{id} claims {claimed:?}, fewer than its consumers observe ({observed:?})"
        );
        assert!(
            observed == claimed || case.get("conservative").is_some(),
            "{id} claims {claimed:?}, more than its consumers observe ({observed:?}), without saying why"
        );
    }
    assert!(classified.is_empty(), "changes cases.json doesn't list: {classified:#?}");
    assert_eq!(met, consumers.keys().cloned().collect(), "every consumer meets a change");
}

/// Microsoft.DotNet.ApiCompat.Tool, pinned for the ApiCompat cross-check.
const APICOMPAT_VERSION: &str = "10.0.403";
