//! Executed .NET service registrations and the constructor graph they compose,
//! read from the application's host or an explicit factory.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md):
//! everything it extracts is the public `GitHubNext.Projections.Extractors.DotnetServices`
//! library (`packages/extractors/sdk-dotnet`), and its extraction is that library's
//! default composition, `DotnetDi.Run()`, as a custom extractor that composes its own
//! conventions on top runs it. This crate only describes it and runs its prebuilt
//! program. Shares the .NET helper in `../dotnet-support`.

use anyhow::Result;
use projections_extractor_dotnet_support::Contract;
use projections_extractor_sdk::{Context, Descriptor, Diagnostic, Trust, fail};
use serde_json::{Value, json};

pub const ID: &str = "dotnet-di";

/// The schema of its extraction.
const SCHEMA: &str = "architecture/v0";

/// The vocabulary every extraction declares, defined in `docs/models/dependency-injection-model.md`.
pub const VOCABULARY: &str = "dependency-injection/v0";

const CONTRACT: Contract = Contract {
    id: ID,
    schema: SCHEMA,
    composition: true,
    validate: |_| Ok(()),
};

/// Host settings a configuration key of the same name would change (case-insensitively), which `inputs.appConfiguration`
/// refuses: the library's `DotnetDi.HostSettings`, which explore needs before any program runs.
const HOST_SETTINGS: [&str; 15] = [
    "applicationName",
    "captureStartupErrors",
    "contentRoot",
    "detailedErrors",
    "environment",
    "hostingStartupAssemblies",
    "hostingStartupExcludeAssemblies",
    "http_ports",
    "https_ports",
    "preventHostingStartup",
    "shutdownTimeoutSeconds",
    "startupAssembly",
    "suppressStatusMessages",
    "urls",
    "webroot",
];

/// Whether a configuration key is a host setting, which `inputs.appConfiguration` refuses.
pub fn host_setting(key: &str) -> bool {
    HOST_SETTINGS.iter().any(|setting| setting.eq_ignore_ascii_case(key))
}

/// The input of placeholder configuration values.
const APP_CONFIGURATION: &str = "appConfiguration";

/// Checks `inputs.appConfiguration` as the library's `DotnetDi.CheckAppConfiguration` does, before anything is read,
/// a snapshot included, which the bridge reads without the program: an object whose keys are configuration keys
/// (`IdentityUrl`, `ConnectionStrings:Catalog`) other than host settings, each a string. Interim, with the bridge
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
fn app_configuration(configuration: &Value) -> Result<()> {
    let invalid = |summary: &str, message: String| Err(fail(summary, Some(Diagnostic::new(message))));
    let Some(entries) = configuration.as_object() else {
        return invalid(
            "inputs.appConfiguration isn't an object of configuration keys and string values: set it to one",
            format!("inputs.{APP_CONFIGURATION} must be an object of configuration keys and string values"),
        );
    };
    for (key, value) in entries {
        if key.trim().is_empty() || key.contains('=') {
            return invalid(
                "inputs.appConfiguration has a key that isn't a configuration key: fix the key the first error names",
                format!("inputs.{APP_CONFIGURATION} has an empty key or one with `=`: {key:?}"),
            );
        }
        if host_setting(key) {
            return invalid(
                "inputs.appConfiguration sets a host setting, not the application's configuration: leave it out, and set the environment with inputs.environment",
                format!(
                    "inputs.{APP_CONFIGURATION}.{key} is a host setting, not the application's configuration; use inputs.environment for the environment"
                ),
            );
        }
        if !value.is_string() {
            return invalid(
                "inputs.appConfiguration has a value that isn't a string: fix the entry the first error names",
                format!("inputs.{APP_CONFIGURATION}.{key} must be a string"),
            );
        }
    }
    Ok(())
}

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: ".NET dependency injection",
        description: "Executed .NET service registrations and the constructor graph they compose",
        schema: SCHEMA,
        renderer: "dependency-injection",
        trust: Trust::WhenExecutingTools,
        access: projections_extractor_sdk::Access::Checkout,
        determinism: projections_extractor_sdk::Determinism::Environmental,
        inputs: json!({
            "project": "Application project path",
            "assembly": "Application assembly; default the project's build output",
            "factoryType": "Optional factory type full name; default the application's host",
            "factoryMethod": "Optional static factory method",
            "environment": "Context environment; default Development",
            "appConfiguration": "Object of placeholder configuration values (key to string) the application requires to build its host, which is never started; the lowest-priority configuration source, so the application's own settings win",
            "dotnet": "The dotnet executable path, not a shell command; default dotnet on PATH",
            "snapshot": "Pre-exported DI state",
        }),
        template_inputs: Some(json!({"project":"src/App/App.csproj"})),
        template_execution: Some(json!({"environment": ["HOME", "USERPROFILE", "DOTNET_ROOT", "NUGET_PACKAGES"]})),
        detects: &["**/Program.cs", "**/Startup.cs"],
    }
}

pub fn requires_trust(inputs: &Value) -> bool {
    projections_extractor_dotnet_support::requires_trust(inputs)
}

/// What its tools reach over the network with `inputs`: NuGet feeds, and whatever services building the application's
/// host reaches (its startup code runs); a snapshot reaches nothing.
pub fn network(inputs: &Value) -> Option<projections_extractor_sdk::Network> {
    use projections_extractor_sdk::{Network, NetworkKind, Offline};
    requires_trust(inputs).then_some(Network {
        reaches: "NuGet feeds, and the services the application's startup names (it builds the application's host)",
        kind: NetworkKind::Application,
        offline: Offline::Unavailable(Some(projections_extractor_sdk::OFFLINE_FROM_SNAPSHOT)),
        remote_only: false,
    })
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let snapshot = named(inputs, &["snapshot"]);
    if !snapshot.is_empty() {
        return snapshot;
    }
    // Without a project to build, it reads the assembly the inputs name.
    if inputs.get("project").is_none() {
        let assembly = named(inputs, &["assembly"]);
        if !assembly.is_empty() {
            return assembly;
        }
    }
    let directory = path(inputs, "project").map_or_else(|| ".".to_owned(), |project| parent(&project));
    let mut hints = under(&directory, &["**/*.cs", "**/*.csproj", "**/appsettings*.json"]);
    hints.extend(under(".", &["**/Directory.Build.props", "**/Directory.Packages.props"]));
    hints
}

/// The built-in's program (`packages/extractors/sdk-dotnet/cmd/dotnet-di`), which composes
/// `GitHubNext.Projections.Extractors.DotnetServices`'s `DotnetDi.Defaults()`. Interim, as the bridge that runs it is
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: &str = "Projections.DotnetDi.dll";

/// The extraction its program draws, or a pre-exported snapshot as it is, each declaring the vocabulary.
pub fn collect(cx: &Context) -> Result<Value> {
    if let Some(configuration) = cx.definition()["inputs"].get(APP_CONFIGURATION) {
        app_configuration(configuration)?;
    }
    let mut extraction = projections_extractor_dotnet_support::program(cx, &CONTRACT, PROGRAM)?;
    extraction["vocabularies"] = json!([VOCABULARY]);
    Ok(extraction)
}

#[cfg(test)]
mod tests {
    use super::*;
    use projections_extractor_sdk::{Failed, Summaries, testing};

    #[test]
    fn app_configuration_is_checked_before_a_snapshot_is_read() {
        let root = std::env::temp_dir().join(format!("dotnet-di-snapshot-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("di.json"),
            r#"{"protocolVersion":0,"schema":"architecture/v0","entities":[],"relationships":[]}"#,
        )
        .unwrap();
        let definition = |configuration: Value| json!({"id": "services", "extractor": ID, "inputs": {"snapshot": "di.json", APP_CONFIGURATION: configuration}});
        let error = collect(&testing::context(&root, definition(json!([])))).unwrap_err();
        let failed = Failed::summarized(&error, Summaries::Sdk);
        assert_eq!(
            failed.summary,
            "inputs.appConfiguration isn't an object of configuration keys and string values: set it to one"
        );
        assert_eq!(
            failed.first,
            Some(Diagnostic::new(
                "inputs.appConfiguration must be an object of configuration keys and string values"
            ))
        );
        let error = format!(
            "{:#}",
            collect(&testing::context(&root, definition(json!({"urls": "x"})))).unwrap_err()
        );
        assert!(error.contains("is a host setting"), "{error}");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
