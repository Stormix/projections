//! NestJS routes: the routes a NestJS application's controllers declare, read from their TypeScript source without the
//! TypeScript compiler, the repository's `node_modules` or running the application.
//!
//! The built-in is the TypeScript library `@githubnext/projections-sdk/extractors/nestjs-routes`'s default composition
//! (`packages/extractors/nestjs-routes/src/routes.ts`), which the Node helper Projections ships runs
//! (`../typescript-support`) with the machine's Node.js. It reads files alone: the runner may give it a commit as Git
//! objects, and it needs no `--trust`. This crate describes it, and holds what must run before or without Node: its
//! inputs' checks, the extraction of a revision without TypeScript source, and which files discovery reads, which
//! `projections explore` reads too.

use anyhow::Result;
use projections_extractor_sdk::{Context, Descriptor, Diagnostic, Program, Trust, extraction, fail, strings, text};
use serde_json::{Value, json};

pub const ID: &str = "nestjs-routes";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "NestJS routes",
        description: "A NestJS application's controllers: each route's method, path, controller handler, version and guards",
        schema: "api/v0",
        renderer: "api",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "sources": "TypeScript files, folders or globs to read; otherwise every .ts file outside node_modules, build output and tests",
            "globalPrefix": "The global prefix every route has, in place of what setGlobalPrefix sets (\"\" for none); otherwise read from each application's setGlobalPrefix call",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &[
            "*.controller.ts",
            "**/*.controller.ts",
            "*.controller.mts",
            "**/*.controller.mts",
            "*.controller.cts",
            "**/*.controller.cts",
        ],
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let sources = globs(inputs, &["sources"]);
    if sources.is_empty() {
        under(".", &["**/*.ts", "**/*.mts", "**/*.cts"])
    } else {
        sources
    }
}

/// The programs this extractor runs with `inputs`, which `projections doctor` and `explore` check are installed: the
/// Node.js the built-in itself runs on, which reads files alone.
pub fn programs(_inputs: &Value) -> Vec<Program> {
    vec![Program::fixed("node", projections_extractor_typescript_support::INSTALL_NODE)]
}

/// The routes the revision's controllers declare, read by the TypeScript library in the Node helper.
pub fn collect(cx: &Context) -> Result<Value> {
    // Checked here too, as the library checks them, so an invalid input fails the same way without Node, and a revision
    // without TypeScript source to discover is absent without it.
    check_inputs(&cx.definition()["inputs"])?;
    if let Some(extraction) = without_source(cx)? {
        return Ok(extraction);
    }
    if let Some(extraction) = without_selection(cx)? {
        return Ok(extraction);
    }
    let mut extraction = projections_extractor_typescript_support::node_helper(cx)?;
    // A status code past JavaScript's safe integers comes as the exact number it is.
    projections_extractor_sdk::numbers::read_written(&mut extraction);
    Ok(extraction)
}

/// The files read without `inputs.sources`, as globs, outside [`IGNORED`] folders and test files.
const DISCOVERED: [&str; 3] = ["**/*.ts", "**/*.mts", "**/*.cts"];

/// The extensions of controllers the library doesn't read: JSX, and JavaScript, which is often build output.
const UNSUPPORTED: [&str; 5] = [".tsx", ".jsx", ".js", ".mjs", ".cjs"];

/// Whether `path` is named as a controller (`orders.controller.tsx`) with an extension the library doesn't read.
fn unsupported(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    UNSUPPORTED
        .iter()
        .any(|extension| name.strip_suffix(extension).is_some_and(|stem| stem.ends_with(".controller")))
}

/// Folders whose controllers describe no application of the repository's: dependencies, build output, tests, fixtures
/// and examples.
const IGNORED: [&str; 14] = [
    "node_modules",
    "dist",
    "build",
    "out",
    "coverage",
    "test",
    "tests",
    "__tests__",
    "__mocks__",
    "e2e",
    "fixtures",
    "examples",
    "vendor",
    "tmp",
];

/// Whether `path` is TypeScript source: `.ts`, `.mts` or `.cts`, not a declaration file.
pub fn source_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    [".ts", ".mts", ".cts"].iter().any(|extension| name.ends_with(extension))
        && ![".d.ts", ".d.mts", ".d.cts"].iter().any(|extension| name.ends_with(extension))
}

/// Whether `path` is a test file: `*.spec.ts`, `*.test.ts`, `*.e2e-spec.ts`.
fn test_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    [".spec.", ".test.", ".e2e-spec."].iter().any(|kind| name.contains(kind))
}

/// Whether `path` is under a folder [`IGNORED`] names.
fn ignored(path: &str) -> bool {
    path.split('/').rev().skip(1).any(|folder| IGNORED.contains(&folder))
}

/// Whether discovery reads `path`: TypeScript source outside tests and ignored folders.
pub fn discovered_source(path: &str) -> bool {
    source_file(path) && !test_file(path) && !ignored(path)
}

/// What the library always leaves out, listed in `metadata.limitations`: its `LIMITATIONS`.
const LIMITATIONS: [&str; 9] = [
    "The routes the controllers' decorators declare, read statically: a controller's or handler's path built from string enum members, const strings and template literals of them is read through the repository's own modules (relative imports, re-exports and the nearest tsconfig.json's paths and baseUrl), to a bounded depth.",
    "Any other computed path (an object's property, a concatenation, a call, a package's export) and a version or option given as a constant aren't evaluated: a handler whose path depends on one is listed as unresolved, with its method, the rest of its path and its guards.",
    "Every route of an application whose global prefix, versioning or RouterModule paths the source doesn't show (a computed argument, calls that disagree, a call outside every application's directory) is unresolved, never given NestJS's default; inputs.globalPrefix supplies a prefix.",
    "A controller is a class decorated with @Controller imported from @nestjs/common, with the handlers of the classes it extends, found by name among the files read (a base class elsewhere, or a mixin, is a warning); a handler a nearer class overrides without a decorator is unresolved.",
    "Every controller read is listed, whether or not a module the application boots imports it; RouterModule.register paths apply to the controllers of the modules they name, matched by class name.",
    "Each application is a file that calls NestFactory.create; the setGlobalPrefix and enableVersioning calls in its directory configure its controllers' routes, except one inside an implementation of the same method on its own object, as NestJS's own forwards it. A global prefix's exclusions match `:param` segments and a trailing wildcard, as path-to-regexp does, and no other patterns.",
    "Controllers are read from TypeScript (.ts, .mts, .cts); one in .tsx or JavaScript is a warning, not read. A file nesting brackets or template literals deeper than 256 is skipped, with a warning.",
    "Routes added outside controllers (middleware, the HTTP adapter's own routes, a document @nestjs/swagger serves) and GraphQL resolvers, microservice message patterns and WebSocket gateways aren't listed.",
    "Routes are listed by path, not in the order NestJS registers them; of several request method decorators on one method, the first (outermost) is read, as NestJS applies it last.",
];

/// The failure of an `inputs.sources` that isn't a list of files, folders and globs, for `error`.
fn invalid_sources(error: &anyhow::Error) -> anyhow::Error {
    fail(
        "inputs.sources isn't a list of sources: name each file, folder or glob, relative to the project",
        Some(Diagnostic::new(format!("{error:#}"))),
    )
}

/// Fails as the library's `options` does on an invalid input: the sources, then the global prefix.
fn check_inputs(inputs: &Value) -> Result<()> {
    let sources = match inputs.get("sources") {
        None => None,
        Some(Value::String(selection)) => Some(vec![selection.clone()]),
        Some(value) => Some(strings(value, "inputs.sources").map_err(|error| invalid_sources(&error))?),
    };
    for source in sources.iter().flatten() {
        text(&json!(source), "inputs.sources").map_err(|error| invalid_sources(&error))?;
    }
    if sources.as_ref().is_some_and(Vec::is_empty) {
        return Err(fail(
            "inputs.sources names nothing: name at least one file, folder or glob, or leave it out to find the controllers",
            Some(Diagnostic::new("inputs.sources must name at least one file, folder or glob")),
        ));
    }
    if !matches!(inputs.get("globalPrefix"), None | Some(Value::Null | Value::String(_))) {
        return Err(fail(
            "inputs.globalPrefix isn't a string: set it to the prefix every route has, or leave it out to read it from the code",
            Some(Diagnostic::new("inputs.globalPrefix must be a string")),
        ));
    }
    Ok(())
}

/// The extraction of a revision that discovery finds nothing to read in (no TypeScript source, and no controller in a
/// language the library doesn't read, which it would warn about): absent, as the library's is, with nothing it needs
/// Node to read. `None` for any other revision, or a definition that selects its sources.
fn without_source(cx: &Context) -> Result<Option<Value>> {
    if cx.definition()["inputs"].get("sources").is_some() {
        return Ok(None);
    }
    let files = cx.files()?;
    let readable = |file: &&String| discovered_source(file) || (unsupported(file) && !test_file(file) && !ignored(file));
    if files.iter().any(|file| readable(&file)) {
        return Ok(None);
    }
    // Discovered, the subject is the files that declare a controller: none here.
    cx.subject_matches_any(&DISCOVERED, &[])?;
    Ok(Some(absent(&cx.definition()["inputs"])))
}

/// The selections `inputs.sources` names, as the library trims them, when it names any.
fn selections(inputs: &Value) -> Vec<String> {
    let named = match inputs.get("sources") {
        Some(Value::String(selection)) => vec![selection.clone()],
        Some(Value::Array(selections)) => selections.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        _ => vec![],
    };
    named
        .iter()
        .map(|selection| match selection.trim_start_matches("./").trim_end_matches('/') {
            // `./` is the project, as `.` is; slashes alone (`/`) name nothing in it, which the project holds.
            "" if selection.starts_with('.') => ".".to_owned(),
            trimmed => trimmed.to_owned(),
        })
        .collect()
}

/// Whether the revision has what `selection` names: a file or folder, or a glob's match among `files`. `None` when
/// that can't be told here (a selection outside the project or the declared scope), which the library reports.
fn selection_exists(cx: &Context, files: &[String], selection: &str) -> Option<bool> {
    if selection.contains(['*', '?']) {
        let glob = projections_extractor_sdk::glob(selection).ok()?;
        Some(files.iter().any(|file| glob.is_match(file)))
    } else {
        cx.exists(selection).ok().or_else(|| declared_subject(cx, selection))
    }
}

/// Whether the anchor `selection` exists as `Context::subject_exists` tells, which `Context::exists` refuses outside
/// the scope this revision expands to though the declared scope's globs cover it (a file the revision doesn't have
/// yet). It is asked of a scratch context, so this check records no anchor of the subject.
fn declared_subject(cx: &Context, selection: &str) -> Option<bool> {
    Context::new(ID, cx.request().clone()).ok()?.subject_exists(selection).ok()
}

/// The extraction of a revision that has none of what `inputs.sources` names (one from before the application):
/// absent, with each a missing input, as the library's is, with nothing it needs Node to read. `None` for any other
/// revision, or a definition that discovers its sources.
fn without_selection(cx: &Context) -> Result<Option<Value>> {
    let selections = selections(&cx.definition()["inputs"]);
    if selections.is_empty() {
        return Ok(None);
    }
    let files = cx.files()?;
    for selection in &selections {
        if selection_exists(cx, files, selection) != Some(false) {
            return Ok(None);
        }
    }
    for selection in &selections {
        if selection.contains(['*', '?']) {
            cx.subject_matches(selection, files)?;
        } else {
            cx.subject_exists(selection)?;
        }
        cx.missing_input(selection);
    }
    Ok(Some(absent(&cx.definition()["inputs"])))
}

/// The global prefix `inputs.globalPrefix` sets, as the library writes it for an application it reads no file of: the
/// prefix as given, or none for `""` or slashes alone.
fn configured_prefix(inputs: &Value) -> Value {
    match inputs.get("globalPrefix").and_then(Value::as_str) {
        Some(prefix) if !prefix.trim_matches('/').is_empty() => json!({"prefix": prefix, "exclude": []}),
        _ => Value::Null,
    }
}

/// The library's extraction of a revision it reads no file of, with the definition's `inputs`.
fn absent(inputs: &Value) -> Value {
    let application =
        json!({"root": "", "bootstraps": [], "globalPrefix": configured_prefix(inputs), "versioning": null, "modulePaths": null});
    let metadata = json!({
        "framework": "nestjs",
        "authority": "NestJS controllers' decorators, read statically by Projections",
        "applications": [application],
        "controllers": [],
        "unresolved": 0,
        "limitations": LIMITATIONS,
    });
    extraction("api/v0", vec![], vec![], Some(metadata))
}

#[cfg(test)]
mod tests;
