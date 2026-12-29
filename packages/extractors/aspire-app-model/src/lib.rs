//! The Aspire app model: the resources an AppHost declares and how they depend on each other, read from its C# source
//! without building or running it.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `GitHubNext.Projections.Extractors.Aspire` library (`packages/extractors/sdk-dotnet`), and its extraction is that
//! library's default composition, `AspireAppModel.Defaults`, as a custom extractor that composes its own conventions on
//! top runs it. This crate describes it and runs its prebuilt program on the machine's .NET 10 runtime; a revision
//! without C# has no AppHost, which needs no .NET. The program only reads files, so it needs no `--trust`. Explore reads
//! what it proposes before any program runs, so [`declares_app_host`] and [`scope`] read AppHosts as the library does,
//! in the runtime crate.

pub use projections_extractor_dotnet_support::aspire::{declares_app_host, scope};

use anyhow::Result;
use projections_extractor_dotnet_support::Contract;
use projections_extractor_sdk::{Access, Context, Descriptor, Determinism, Trust, extraction};
use serde_json::{Value, json};

pub const ID: &str = "aspire-app-model";

/// The schema of its extraction.
const SCHEMA: &str = "architecture/v0";

/// The vocabulary every extraction declares, defined in `docs/models/aspire-model.md`: it names the relationship kinds.
const VOCABULARY: &str = "aspire/v0";

/// The built-in's program (`packages/extractors/sdk-dotnet/cmd/aspire-app-model`), which composes
/// `GitHubNext.Projections.Extractors.Aspire`'s `AspireAppModel.Defaults`. Interim, as the bridge that runs it is
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: &str = "Projections.AspireAppModel.dll";

const CONTRACT: Contract = Contract {
    id: ID,
    schema: SCHEMA,
    composition: false,
    validate: |_| Ok(()),
};

/// What a revision without an AppHost misses: every C# file.
const SOURCES: &str = "**/*.cs";

/// The limits of reading an AppHost's source rather than running it: the library's `metadata.limitations`, which a
/// revision without C# gives here without running it. A native test holds the two alike (`tests/output.rs`).
const LIMITATIONS: [&str; 7] = [
    "The app model is read from the AppHost's C# source without building or running it: resources whose names are computed at run time, resources a helper in a package or another project adds, and calls on values the source doesn't trace to a resource are listed in metadata.unresolved rather than guessed.",
    "Helper methods (extension methods, including C# 14 extension blocks', and local functions) are followed when the AppHost's project declares them; calls into packages or other projects are read as the integration methods they name.",
    "Enum members, extension properties, switch expressions on constants and LINQ's Select, ToDictionary and ForEach over known collections are evaluated; any other lambda is read once, conditionally, with its parameters unknown.",
    "Conditions and loops aren't evaluated: what they add is included and marked conditional, a value a condition chooses (a variable assigned in a branch, a conditional expression, a helper's returns) is each alternative, conditionally, and a loop's resources are only found when their names are constant.",
    "#if, #elif and #else are evaluated against the symbols the project defines (DefineConstants) and the file's #define and #undef. Any other symbol (DEBUG, a template's options) is unknown: each branch it decides is conditional, with its full condition in data.condition, and each resource it adds is that branch's, named with its own test (db [UseSqlServer], db [else]).",
    "Kinds come from the Add method's name: an integration Projections doesn't know is a resource, with its method in data.method. Default images, ports and companion containers that integrations add (WithPgAdmin, WithRedisInsight) aren't modeled; their calls are listed in data.calls.",
    "Parameter and connection-string values are never read, only whether a parameter is secret.",
];

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Aspire app model",
        description: "The resources an Aspire AppHost declares (projects, containers, executables, databases, caches, brokers and parameters) with their references and waits, read from its C# source",
        schema: SCHEMA,
        renderer: "architecture",
        trust: Trust::None,
        access: Access::Files,
        determinism: Determinism::Pure,
        inputs: json!({
            "include": "Array of globs selecting the C# files to read; default every .cs file. A file that calls DistributedApplication.CreateBuilder is an AppHost",
            "exclude": "Array of globs to skip, in addition to bin and obj directories",
            "includeTests": "Set true to read AppHosts in test projects too (a project that sets IsTestProject or references a test SDK or framework, or a tests directory); by default they are skipped"
        }),
        template_inputs: None,
        template_execution: None,
        // Explore proposes it only for a file that calls DistributedApplication.CreateBuilder.
        detects: &["**/AppHost.cs", "**/apphost.cs", "**/Program.cs"],
    }
}

/// Reading the source starts nothing of the repository's: the .NET runtime runs the built-in itself, so it needs no
/// trust (`.decisions/0098-programs-need-trust-per-input.md`).
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let include = globs(inputs, &["include"]);
    if !include.is_empty() {
        return include;
    }
    under(
        ".",
        &["**/*AppHost*/**", "**/AppHost.cs", "**/apphost.cs", "**/Program.cs", "**/*.csproj"],
    )
}

/// The program `projections doctor` and `explore` check is installed: the machine's `dotnet`, which runs the built-in's
/// program on the .NET 10 runtime.
pub fn programs(_inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    vec![projections_extractor_sdk::Program::fixed(
        "dotnet",
        "install the .NET 10 runtime (https://dotnet.microsoft.com/download/dotnet/10.0) on PATH, outside the repository, which runs the built-in's program",
    )]
}

/// The extraction the library's default composition draws, by its program; a revision without C# is absent here, as the
/// library finds it, so it needs no .NET.
pub fn collect(cx: &Context) -> Result<Value> {
    if without_sources(cx)? {
        return Ok(absent());
    }
    projections_extractor_dotnet_support::reading_program(cx, &CONTRACT, PROGRAM)
}

/// Whether the revision has no C# file at all, when its inputs are ones the library accepts: then it has no AppHost,
/// whatever they select. Any input the library refuses is its program's to say.
fn without_sources(cx: &Context) -> Result<bool> {
    let inputs = &cx.definition()["inputs"];
    let globs = |name: &str| match inputs.get(name) {
        None | Some(Value::Null) => true,
        Some(Value::Array(patterns)) => patterns.iter().all(|pattern| {
            pattern
                .as_str()
                .is_some_and(|pattern| !pattern.trim().is_empty() && !pattern.contains('\0'))
        }),
        Some(_) => false,
    };
    let tests = matches!(inputs.get("includeTests"), None | Some(Value::Null | Value::Bool(_)));
    if !globs("include") || !globs("exclude") || !tests {
        return Ok(false);
    }
    Ok(!cx.files()?.iter().any(|file| file.ends_with(".cs")))
}

/// The extraction of a revision without an AppHost, as the library draws it.
fn absent() -> Value {
    let metadata = json!({
        "source": "Aspire AppHost C# source, read statically by Projections",
        "appHosts": 0,
        "unresolved": [],
        "limitations": LIMITATIONS,
    });
    let mut extraction = extraction(SCHEMA, vec![], vec![], Some(metadata));
    extraction["vocabularies"] = json!([VOCABULARY]);
    extraction["missingInputs"] = json!([SOURCES]);
    extraction["presence"] = json!("absent");
    extraction
}
