//! Ecto schema: the tables, columns, keys and associations an Elixir application's Ecto schema modules declare, with the
//! indexes and check constraints its migrations leave, read without running the application, Mix or a database.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! Elixir library `Projections.Ecto` (`packages/extractors/sdk-elixir/ecto`), and its extraction is that library's
//! default composition, run by its program (`packages/extractors/sdk-elixir/cmd/ecto-schema`) as a custom extractor that
//! composes its own schema macros on top runs it. This crate describes it, and runs the program with the machine's
//! Elixir; a revision without Elixir sources or migrations has no schema, which needs no Elixir. It reads the sources as
//! text and never runs the examined repository's code, so it needs no `--trust`.

use anyhow::{Result, ensure};
use projections_extractor_elixir_support::paths;
use projections_extractor_elixir_support::program::{ELIXIR, Program};
use projections_extractor_sdk::{Context, Descriptor, Diagnostic, Trust, database_extraction, fail, strings, text};
use serde_json::{Value, json};

pub const ID: &str = "ecto-schema";

/// The extraction schema.
const SCHEMA: &str = "database/v0";

/// The sources discovered without `inputs.paths`: the subject, which a revision without them lacks.
const DISCOVERED: &str = "**/lib/**/*.ex";

/// What an extraction says it is not: the library's `Projections.Ecto.limitations/0`, which a test checks are these
/// (`tests/library.rs`).
pub const LIMITATIONS: [&str; 6] = [
    "The data model the schema modules declare, not a live database: columns come from fields, belongs_to, embeds and timestamps, so nullability, database defaults and columns no schema declares aren't known.",
    "Column types are Ecto types as written (:string, {:array, :string}, Ecto.Enum), not the database's types.",
    "belongs_to is drawn as a foreign key whether or not a migration enforces it; has_one and has_many add one on the related schema's column when that schema has no belongs_to for it.",
    "Indexes, unique indexes and check constraints come from the migrations' change and up functions, applied in order; those created with execute, conditionally or in loops, and those on tables no schema maps, are left out.",
    "@primary_key, @foreign_key_type, @timestamps_opts, @schema_prefix and aliases are read where the module sets them, or where a used module's __using__ (or a module it uses) sets them literally.",
    "Embedded schemas are drawn as cards of their own; the columns that embed them name their module in their type.",
];

/// Directories whose sources describe other applications, which the library leaves out (its `@ignored`).
const IGNORED: [&str; 10] = [
    "test",
    "tests",
    "fixtures",
    "examples",
    "vendor",
    "node_modules",
    "tmp",
    "deps",
    "_build",
    "priv",
];

/// The built-in's program, which composes `Projections.Ecto`'s `defaults`. Interim, as the bridge that runs it is
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: Program = Program {
    id: ID,
    libraries: &["elixir", "ecto"],
    schema: SCHEMA,
    validate,
};

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Ecto schema",
        description: "Ecto schema modules: tables, fields, keys, associations and embeds, with the indexes and check constraints migrations add",
        schema: SCHEMA,
        renderer: "database",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "paths": "Directories or files to read schema modules from; otherwise every lib directory's .ex files",
            "migrations": "Migration directories, or false to read none; otherwise every priv/<repo>/migrations",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &["lib/**/*.ex", "**/lib/**/*.ex"],
    }
}

/// Reading Elixir sources runs only the machine's Elixir and the program, never the repository's code.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let mut hints = named(inputs, &["paths"]);
    if hints.is_empty() {
        hints = under(".", &["**/lib/**/*.ex"]);
    }
    match &inputs["migrations"] {
        Value::Bool(false) => {}
        Value::Null | Value::Bool(true) => hints.extend(under(".", &["**/priv/*/migrations/**"])),
        _ => hints.extend(named(inputs, &["migrations"])),
    }
    hints
}

/// The programs this extractor runs, which `projections doctor` and `explore` check are installed: the machine's
/// Elixir, which runs its program.
pub fn programs(_inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    vec![projections_extractor_sdk::Program::fixed(
        ELIXIR,
        "install Elixir 1.16 or newer, on Erlang/OTP 25 or newer (https://elixir-lang.org/install.html), on PATH outside the repository, which runs the built-in's program",
    )]
}

/// The default composition of the `Projections.Ecto` library's stages, run by its program; a revision without Elixir
/// sources or migrations is absent here, as the library finds it, so it needs no Elixir.
pub fn collect(cx: &Context) -> Result<Value> {
    // Checked here too, as the program checks them, so an invalid input fails the same way without Elixir.
    check_inputs(&cx.definition()["inputs"])?;
    if let Some(absent) = without_sources(cx)? {
        return Ok(absent);
    }
    projections_extractor_elixir_support::program::run(cx, &PROGRAM)
}

/// The extraction of a revision with nothing the library would read, as the library writes it, when its inputs are
/// the defaults (`inputs.migrations` may be a boolean): no Elixir source in a `lib` directory, and no migration it
/// would apply.
fn without_sources(cx: &Context) -> Result<Option<Value>> {
    let inputs = &cx.definition()["inputs"];
    let empty = serde_json::Map::new();
    let Some(given) = inputs.as_object().or(inputs.is_null().then_some(&empty)) else {
        return Ok(None);
    };
    let migrations = match given.get("migrations") {
        None | Some(Value::Bool(true)) => true,
        Some(Value::Bool(false)) => false,
        Some(_) => return Ok(None),
    };
    if given.keys().any(|key| key != "migrations") {
        return Ok(None);
    }
    let files = cx.files()?;
    let read = |file: &String| (in_lib(file) && !ignored(file, true)) || (migrations && migration(file) && !ignored(file, false));
    if files.iter().any(read) {
        return Ok(None);
    }
    // Records the subject's absence, as the library does: no source declares a schema.
    cx.subject_matches(DISCOVERED, &[])?;
    let extraction = json!({
        "protocolVersion": 0,
        "schema": SCHEMA,
        "entities": [],
        "relationships": [],
        "metadata": {
            "framework": "ecto",
            "authority": "Ecto schema modules and migrations, read statically by Projections",
            "sources": [],
            "migrations": 0,
            "skipped": [],
            "limitations": LIMITATIONS,
        },
    });
    database_extraction(extraction).map(Some)
}

/// That `inputs.paths` and `inputs.migrations` are what they must be, failing as the program does (the library's
/// `Projections.Ecto.Options.read/1`).
fn check_inputs(inputs: &Value) -> Result<()> {
    let paths = match inputs.get("paths") {
        None => None,
        Some(Value::String(path)) => Some(vec![path.clone()]),
        Some(value) => Some(strings(value, "inputs.paths").map_err(|error| invalid_paths(&error))?),
    };
    if let Some(paths) = paths {
        (|| {
            ensure!(!paths.is_empty(), "inputs.paths must name at least one directory or file");
            entries(&paths, "inputs.paths")?;
            inside(&paths, "inputs.paths")
        })()
        .map_err(|error| invalid_paths(&error))?;
    }
    let directories = match inputs.get("migrations") {
        None | Some(Value::Bool(_)) => vec![],
        Some(Value::String(directory)) => vec![directory.clone()],
        Some(value) => strings(value, "inputs.migrations").map_err(|error| invalid_migrations(&error))?,
    };
    entries(&directories, "inputs.migrations")
        .and_then(|()| inside(&directories, "inputs.migrations"))
        .map_err(|error| invalid_migrations(&error))
}

/// That each of `paths` stays inside the project, as the library normalizes it (`Projections.Elixir.Paths`):
/// [`paths::leaves_project`].
fn inside(paths: &[String], label: &str) -> Result<()> {
    for path in paths {
        ensure!(
            !paths::leaves_project(path),
            "{label} must stay inside the project, and `{path}` leaves it"
        );
    }
    Ok(())
}

/// The failure of an `inputs.paths` that doesn't name directories and files, for `error`.
fn invalid_paths(error: &anyhow::Error) -> anyhow::Error {
    fail(
        "inputs.paths doesn't name directories or files: name those to read schemas from, or leave it out to read every lib directory",
        Some(Diagnostic::new(format!("{error:#}"))),
    )
}

/// The failure of an `inputs.migrations` that doesn't name directories, for `error`.
fn invalid_migrations(error: &anyhow::Error) -> anyhow::Error {
    fail(
        "inputs.migrations doesn't name directories: name the migration directories to apply, or set it to false to apply none",
        Some(Diagnostic::new(format!("{error:#}"))),
    )
}

/// That each of `values` is a nonempty string without NULs, as an entry of the input `label` must be.
fn entries(values: &[String], label: &str) -> Result<()> {
    for value in values {
        text(&json!(value), label)?;
    }
    Ok(())
}

/// Whether a directory `path` is in is one of [`IGNORED`] (but `priv`, unless `priv` counts).
fn ignored(path: &str, priv_counts: bool) -> bool {
    path.split('/')
        .rev()
        .skip(1)
        .any(|segment| IGNORED.contains(&segment) && (priv_counts || segment != "priv"))
}

/// Whether `path` is an Elixir source in a `lib` directory.
fn in_lib(path: &str) -> bool {
    path.ends_with(".ex") && path.split('/').rev().skip(1).any(|segment| segment == "lib")
}

/// Whether `path` is a migration: `[<app>/]priv/<repo>/migrations/<name>.exs`.
fn migration(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    matches!(parts.as_slice(), [.., "priv", _, "migrations", name] if name.ends_with(".exs"))
}

/// That every column has a type, as `database/v0` requires.
fn validate(value: &Value) -> Result<()> {
    database_extraction(value.clone()).map(|_| ())
}
