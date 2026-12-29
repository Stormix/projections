//! Django migrations: the schema a Django project's or library's committed migrations build, read without importing the
//! project or running a database.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! Python library `projections_django.migrations` (`packages/extractors/sdk-python/django`), and its extraction is that
//! library's default composition, run by its program (`packages/extractors/sdk-python/cmd/django-migrations`) as a
//! custom extractor that composes its own conventions on top runs it. This crate describes it, and runs the program
//! with the machine's Python; a revision without migrations has no tables, which needs no Python. It reads the
//! migrations as text and never runs the examined repository's code, so it needs no `--trust`.

use anyhow::Result;
use projections_extractor_python_support::{DEFAULT_LAUNCHERS, Program};
use projections_extractor_sdk::{Context, Descriptor, Trust, database_extraction, glob, text};
use regex::Regex;
use serde_json::{Value, json};

pub const ID: &str = "django-migrations";

/// The extraction schema.
const SCHEMA: &str = "database/v0";

/// Where the subject is: a revision without a migration module has no tables.
const MIGRATIONS: &str = "**/migrations/*.py";

/// What an extraction without tables says it is not: the library's `LIMITATIONS`, which a test of the library checks are
/// these (`tests/test_migrations.py`).
const LIMITATIONS: [&str; 6] = [
    "The schema the committed migrations build on a new database, replayed without Python or a database: not a live database, and not model changes that have no migration yet (makemigrations --check finds those).",
    "RunSQL and RunPython operations, operations Django doesn't define, custom field classes and operations lists built by code are listed in metadata.opaque, never interpreted. A custom field's column keeps the field's name and its class as its type, unless inputs.fields names the Django field class it stands for.",
    "type is Django's internal field type; databaseType is the column type Django's schema editor writes for inputs.backend, or null where it depends on more than the migration says.",
    "Keys to models outside the apps read link to no table: Django's own auth, contenttypes, sites, sessions, admin, flatpages and redirects tables are named, and other models are listed in metadata.externalModels.",
    "An app's label is the label its apps.py AppConfig declares, else its directory's name; MIGRATION_MODULES, routers and settings are not read.",
    "An automatic many-to-many table's key has the class of its model's automatic key.",
];

/// App directories the library leaves out when `inputs.exclude` isn't set (its `DEFAULT_EXCLUDE`).
const DEFAULT_EXCLUDE: [&str; 8] = [
    "**/test/**",
    "**/tests/**",
    "**/testing/**",
    "**/fixtures/**",
    "**/examples/**",
    "**/vendor/**",
    "**/site-packages/**",
    "**/node_modules/**",
];

/// The Python that runs the built-in's program.
const DEFAULT_PYTHON: &str = "python3";

/// The built-in's program, which composes `projections_django.migrations`' `defaults`. Interim, as the bridge that runs
/// it is (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: Program = Program {
    id: ID,
    libraries: &["django"],
    schema: SCHEMA,
    validate,
};

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Django migrations",
        description: "The schema a Django project's or library's committed migrations build: tables, columns, keys, indexes and constraints",
        schema: SCHEMA,
        renderer: "database",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "apps": "Globs of the app directories to read (the directories holding migrations/); default every app",
            "exclude": "Globs of app directories to leave out; default test, fixture, example and vendored directories",
            "userModel": "The model settings.AUTH_USER_MODEL names, as app_label.ModelName; default auth.User",
            "swappable": "Other swappable settings' models, as {\"SETTING\": \"app_label.ModelName\"}",
            "fields": "Custom field classes' Django field classes, as {\"package.fields.MoneyField\": \"DecimalField\"}",
            "backend": "The database backend whose column types are shown: postgresql (default), mysql or sqlite",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &["**/migrations/0*.py"],
    }
}

/// Reading migrations runs only the machine's Python and its standard library, never the repository's code.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let apps = globs(inputs, &["apps"]);
    if apps.is_empty() {
        return under(".", &["**/migrations/*.py"]);
    }
    apps.iter().flat_map(|app| under(app, &["migrations"])).collect()
}

/// The programs this extractor runs, which `projections doctor` and `explore` check are installed: the machine's
/// Python, which runs its program.
pub fn programs(_inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    let alternatives: Vec<&str> = DEFAULT_LAUNCHERS.iter().skip(1).map(|launcher| launcher[0]).collect();
    vec![
        projections_extractor_sdk::Program::fixed(
            DEFAULT_PYTHON,
            "install Python 3.9 or newer (https://www.python.org/downloads/) on PATH, outside the repository, which runs the built-in's program",
        )
        .or(&alternatives),
    ]
}

/// The default composition of the `projections_django.migrations` library's stages, run by its program; a revision
/// without migrations is absent here, as the library finds it, so it needs no Python.
pub fn collect(cx: &Context) -> Result<Value> {
    if let Some(absent) = without_migrations(cx)? {
        return Ok(absent);
    }
    projections_extractor_python_support::run(cx, &PROGRAM)
}

/// The extraction of a revision without a migration of the apps read, as the library writes it, when every input is one it reads
/// as valid: the backend, the user model, the swappable models and the app globs (`inputs.fields`, whose classes only
/// the library knows, and any input it refuses, are the program's to say).
fn without_migrations(cx: &Context) -> Result<Option<Value>> {
    let inputs = &cx.definition()["inputs"];
    let empty = serde_json::Map::new();
    let Some(given) = inputs.as_object().or(inputs.is_null().then_some(&empty)) else {
        return Ok(None);
    };
    if given
        .keys()
        .any(|key| !matches!(key.as_str(), "backend" | "userModel" | "swappable" | "apps" | "exclude"))
    {
        return Ok(None);
    }
    let backend = match given.get("backend").map(Value::as_str) {
        None | Some(Some("postgresql" | "postgres")) => "postgresql",
        Some(Some("mysql")) => "mysql",
        Some(Some("sqlite" | "sqlite3")) => "sqlite",
        Some(_) => return Ok(None),
    };
    let user_model = match given.get("userModel") {
        None => "auth.User",
        Some(value) => match text(value, "inputs.userModel") {
            Ok(model) if names_a_model(model) => model,
            _ => return Ok(None),
        },
    };
    let swappable_valid = given.get("swappable").is_none_or(|value| {
        value.as_object().is_some_and(|settings| {
            settings
                .values()
                .all(|model| text(model, "inputs.swappable").is_ok_and(names_a_model))
        })
    });
    let globs_valid = ["apps", "exclude"].iter().all(|name| given.get(*name).is_none_or(globs));
    if !swappable_valid || !globs_valid {
        return Ok(None);
    }
    let selected = |name: &str| given.get(name).map(patterns);
    if has_migrations(cx.files()?, selected("apps").as_deref(), selected("exclude").as_deref())? {
        return Ok(None);
    }
    // Records the subject's absence, as the library does: none of its migrations are the apps' read.
    cx.subject_matches_any(&[MIGRATIONS], &[])?;
    let extraction = json!({
        "protocolVersion": 0,
        "schema": SCHEMA,
        "entities": [],
        "relationships": [],
        "metadata": {
            "framework": "django",
            "authority": "Django migrations, replayed by Projections",
            "backend": backend,
            "userModel": user_model,
            "apps": [],
            "extensions": [],
            "externalModels": [],
            "opaque": [],
            "limitations": LIMITATIONS,
        },
    });
    database_extraction(extraction).map(Some)
}

/// Whether `files` hold a migration of an app the library reads, by its rules (`projections_django.migrations.discover`
/// and the files stage): a module of a directory's `migrations/` package, the package's `__init__.py` listed, but
/// `__init__.py` and the modules Django skips (starting with `_` or `~`), in an app the globs `apps` select (every app
/// without them) but those `exclude` leave out ([`DEFAULT_EXCLUDE`] without it).
fn has_migrations(files: &[String], apps: Option<&[String]>, exclude: Option<&[String]>) -> Result<bool> {
    let include = apps.map(directory_globs).transpose()?;
    let exclude = directory_globs(exclude.unwrap_or(&DEFAULT_EXCLUDE.map(str::to_owned)))?;
    let listed: std::collections::BTreeSet<&str> = files.iter().map(String::as_str).collect();
    Ok(files.iter().any(|file| {
        let Some((package, module)) = file.rsplit_once('/') else {
            return false;
        };
        let Some((directory, "migrations")) = package.rsplit_once('/') else {
            return false;
        };
        let app = |globs: &[Regex]| globs.iter().any(|glob| glob.is_match(directory));
        module.ends_with(".py")
            && !module.starts_with(['_', '~'])
            && listed.contains(format!("{package}/__init__.py").as_str())
            && include.as_deref().is_none_or(app)
            && !app(&exclude)
    }))
}

/// App directory globs as the library matches them: one ending in `/**` also matches the directory itself.
fn directory_globs(patterns: &[String]) -> Result<Vec<Regex>> {
    let mut compiled = Vec::new();
    for pattern in patterns {
        let pattern = pattern.trim_start_matches("./").trim_end_matches('/');
        compiled.push(glob(pattern)?);
        if let Some(directory) = pattern.strip_suffix("/**") {
            compiled.push(glob(directory)?);
        }
    }
    Ok(compiled)
}

/// The globs an input names, checked by [`globs`]: a glob, or a list of them.
fn patterns(value: &Value) -> Vec<String> {
    match value {
        Value::Array(patterns) => patterns.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        other => other.as_str().map(str::to_owned).into_iter().collect(),
    }
}

/// Whether `value` is app directory globs as the library reads them: a glob, or a list of them.
fn globs(value: &Value) -> bool {
    match value {
        Value::String(_) => text(value, "inputs.apps").is_ok(),
        Value::Array(patterns) => patterns.iter().all(|pattern| text(pattern, "inputs.apps").is_ok()),
        _ => false,
    }
}

/// Whether `model` is `app_label.ModelName`.
fn names_a_model(model: &str) -> bool {
    model
        .split_once('.')
        .is_some_and(|(app, name)| !app.is_empty() && !name.is_empty() && !name.contains('.'))
}

/// That every column has a type, as `database/v0` requires.
fn validate(value: &Value) -> Result<()> {
    database_extraction(value.clone()).map(|_| ())
}
