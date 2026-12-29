//! The tables a Laravel application's migrations build: columns, keys, indexes and foreign keys, read statically.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public PHP
//! library `githubnext/projections-laravel` (`packages/extractors/sdk-php/laravel`, its `GitHubNext\Projections\Laravel\
//! Schema` namespace), and its extraction is that library's default composition, run by its program
//! (`packages/extractors/sdk-php/cmd/laravel-schema`) as a custom extractor that composes its own conventions on top runs
//! it. This crate describes it, and runs the program with the machine's PHP; a revision with no migration or schema dump
//! has no tables, which needs no PHP. The library reads the source itself, never running it, so it needs no `--trust`.

use anyhow::Result;
use projections_extractor_php_runtime::{PHP, Program};
use projections_extractor_php_support::laravel;
use projections_extractor_sdk::{Context, Descriptor, Trust, database_extraction};
use serde_json::{Value, json};

pub const ID: &str = "laravel-schema";

/// The extraction schema.
const SCHEMA: &str = "database/v0";

/// The built-in's program, which composes `GitHubNext\Projections\Laravel\Schema\LaravelSchema::defaults`. Interim, as
/// the bridge that runs it is (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: Program = Program {
    id: ID,
    libraries: &["laravel"],
    schema: SCHEMA,
    validate,
};

/// The subject's anchors when the inputs name none: the globs of the migrations and schema dumps the library reads,
/// each missing in a revision where it reads none.
const ANCHORS: [&str; 2] = ["**/database/migrations/*.php", "**/database/schema/*-schema.sql"];

/// The most the library reads of a file it reads as text (`Files::MAX_BYTES`), a `composer.json` among them.
const MAX_MANIFEST_BYTES: usize = 32 * 1024 * 1024;

/// What the library's extraction says it doesn't show (`LaravelSchema`'s `Schema::LIMITATIONS`), for a revision with no
/// tables, which this writes without running it. A test checks they are the library's.
const LIMITATIONS: [&str; 6] = [
    "The schema a new database has after the migrations in database/migrations (and inputs.paths), applied in file-name order without PHP or a database; migrations a package or a service provider's loadMigrationsFrom adds are read only when inputs.paths names their directory.",
    "Types are Laravel's Blueprint types with the arguments Laravel gives them (string(255), decimal(8, 2)), not a database's SQL types; Schema::defaultStringLength set in a service provider isn't read, and a schema dump's SQL types are mapped back to Blueprint types.",
    "Conditions on what the schema has (Schema::hasTable, hasColumn, hasColumns, hasIndex) are evaluated; any other condition, a loop, raw SQL (DB::statement), a computed name and a method Projections doesn't know are listed in metadata.unresolved, and statements that change rows rather than the schema in metadata.skipped.",
    "foreignId()->constrained() references the table its column names, pluralized with English rules; foreignIdFor() a model's default table and key, not a $table or $primaryKey the model overrides.",
    "A table no migration read creates (a package's) is shown with only the changes the migrations read make to it, marked external.",
    "Migrations run against another connection (Schema::connection, $connection) are shown with that connection in their tables' IDs.",
];

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Laravel schema",
        description: "The tables a Laravel application's migrations build: columns, keys, indexes and foreign keys",
        schema: SCHEMA,
        renderer: "database",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "application": "The Laravel application's directory; otherwise every application whose composer.json requires laravel/framework",
            "paths": "More migration directories, as a service provider's loadMigrationsFrom adds them",
            "dump": "The schema dump to start from; default the application's database/schema/<connection>-schema.sql",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &[
            "database/migrations/*.php",
            "**/database/migrations/*.php",
            "database/schema/*-schema.sql",
            "**/database/schema/*-schema.sql",
        ],
    }
}

/// Reading migrations runs nothing of the repository's: PHP runs only the built-in's own program, which reads them as
/// text.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    const FILES: [&str; 3] = ["database/migrations/*.php", "database/schema/*-schema.sql", "config/database.php"];
    let mut hints = match path(inputs, "application") {
        Some(application) => under(&application, &FILES),
        None => under(
            ".",
            &FILES
                .map(|file| format!("**/{file}"))
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
        ),
    };
    hints.extend(globs(inputs, &["paths"]).iter().map(|path| format!("{path}/*.php")));
    hints.extend(named(inputs, &["dump"]));
    hints
}

/// The programs this extractor runs, which `projections doctor` and `explore` check are installed: the machine's PHP,
/// which runs its program.
pub fn programs(_inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    vec![projections_extractor_sdk::Program::fixed(
        PHP,
        "install PHP 8.3 or newer (https://www.php.net/downloads) on PATH, outside the repository, which runs the built-in's program; only its built-in extensions are used",
    )]
}

/// The default composition of the `githubnext/projections-laravel` library's stages, run by its program; a revision
/// with no migration or schema dump, and inputs that name none, is absent here, as the library finds it, so it needs no
/// PHP.
pub fn collect(cx: &Context) -> Result<Value> {
    if without_migrations(cx)? {
        return database_extraction(json!({
            "protocolVersion": 0,
            "schema": SCHEMA,
            "entities": [],
            "relationships": [],
            "metadata": {
                "framework": "laravel",
                "authority": "Laravel migrations, applied by Projections",
                "applications": [],
                "unresolved": [],
                "skipped": [],
                "limitations": LIMITATIONS,
            },
        }));
    }
    projections_extractor_php_runtime::run(cx, &PROGRAM)
}

/// Whether the revision has none of the migrations and dumps the library reads when the inputs name none: the
/// applications it finds (`Applications::find`, which `laravel::applications` agrees with), each one's migrations
/// directly in `database/migrations` outside ignored directories, and its `database/schema/*-schema.sql` dumps. Absent,
/// the subject's anchors are recorded as the library records them, against the files it would read: none. Inputs that
/// name an application, paths or a dump are the program's to check and read.
fn without_migrations(cx: &Context) -> Result<bool> {
    let inputs = &cx.definition()["inputs"];
    if ["application", "paths", "dump"].iter().any(|name| inputs.get(name).is_some()) {
        return Ok(false);
    }
    let files = cx.files()?.to_vec();
    let read = |path: &str| {
        cx.read_bytes(path, MAX_MANIFEST_BYTES)
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
    };
    for root in laravel::applications(&files, &read) {
        let read_by_library = |file: &String| {
            let migration = file
                .strip_prefix(&format!("{root}database/migrations/"))
                .is_some_and(|name| !name.contains('/') && name.ends_with(".php") && name.contains('_'));
            let dump = file
                .strip_prefix(&format!("{root}database/schema/"))
                .is_some_and(|name| !name.contains('/') && name.ends_with("-schema.sql"));
            (migration && !laravel::ignored(&file[root.len()..])) || dump
        };
        if files.iter().any(read_by_library) {
            return Ok(false);
        }
    }
    Ok(!cx.subject_matches_any(&ANCHORS, &[])?)
}

/// That the extraction is a database one, each column with its type, as `database/v0` requires.
fn validate(value: &Value) -> Result<()> {
    database_extraction(value.clone()).map(|_| ())
}
