//! A Laravel application's routes: each route's verbs, path, controller action, name and middleware, read statically.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public PHP
//! library `githubnext/projections-laravel` (`packages/extractors/sdk-php/laravel`, its `GitHubNext\Projections\Laravel\
//! Routes` namespace), and its extraction is that library's default composition, run by its program
//! (`packages/extractors/sdk-php/cmd/laravel-routes`) as a custom extractor that composes its own conventions on top runs
//! it. This crate describes it, and runs the program with the machine's PHP; a revision with no route file or routing
//! registration has no routes, which needs no PHP. The library reads the source itself, never running it, so it needs no
//! `--trust`.

use anyhow::Result;
use projections_extractor_php_runtime::{PHP, Program};
use projections_extractor_sdk::{Context, Descriptor, Trust};
use serde_json::{Value, json};

pub const ID: &str = "laravel-routes";

/// The extraction schema.
const SCHEMA: &str = "api/v0";

/// The built-in's program, which composes `GitHubNext\Projections\Laravel\Routes\LaravelRoutes::defaults`. Interim, as
/// the bridge that runs it is (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: Program = Program {
    id: ID,
    libraries: &["laravel"],
    schema: SCHEMA,
    validate,
};

/// The globs the library finds an application's route files and routing registrations with when its inputs name none:
/// a revision that matches none has no routes.
const ANCHORS: [&str; 3] = [
    "**/routes/*.php",
    "**/bootstrap/app.php",
    "**/app/Providers/RouteServiceProvider.php",
];

/// What the library's extraction says it doesn't show (`LaravelRoutes::LIMITATIONS`), for a revision with no routes,
/// which this writes without running it. A test checks they are the library's.
const LIMITATIONS: [&str; 5] = [
    "The routes the application's route files declare, read statically: routes a package registers (Auth::routes(), Fortify, Folio pages, broadcasting) and routes built from computed values are listed as unresolved, not expanded (a route's computed modifier is marked on it); a foreach over a literal list and a class constant declared as a literal are read.",
    "The route files read are those bootstrap/app.php's withRouting or a RouteServiceProvider registers, under their middleware group and prefix (Laravel's web and api defaults when neither is found); other files in routes/ (but console.php and channels.php) are read without a group's attributes and listed in metadata.applications as unregistered.",
    "Conditions such as `if (app()->environment('local'))` are recorded as written, not evaluated: a route under one is listed with it.",
    "Middleware is listed as declared (group names, aliases and classes), not expanded into the members of Laravel's default web and api groups; the changes bootstrap/app.php's withMiddleware or app/Http/Kernel.php makes to them are their own entities.",
    "Routes are listed by path, not in the order Laravel matches them; Route::resourceVerbs, model bindings and implicit enum bindings aren't read.",
];

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Laravel routes",
        description: "A Laravel application's routes: each route's verbs, path, controller action, name and middleware",
        schema: SCHEMA,
        renderer: "api",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "application": "The Laravel application's directory; otherwise every application whose composer.json requires laravel/framework",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &["routes/*.php", "**/routes/*.php"],
    }
}

/// Reading route files runs nothing of the repository's: PHP runs only the built-in's own program, which reads them as
/// text.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    const FILES: [&str; 4] = [
        "routes/**",
        "bootstrap/app.php",
        "app/Providers/RouteServiceProvider.php",
        "app/Http/Kernel.php",
    ];
    match path(inputs, "application") {
        Some(application) => under(&application, &FILES),
        None => {
            let anywhere: Vec<String> = FILES.iter().map(|file| format!("**/{file}")).collect();
            under(".", &anywhere.iter().map(String::as_str).collect::<Vec<_>>())
        }
    }
}

/// The programs this extractor runs, which `projections doctor` and `explore` check are installed: the machine's PHP,
/// which runs its program.
pub fn programs(_inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    vec![projections_extractor_sdk::Program::fixed(
        PHP,
        "install PHP 8.3 or newer (https://www.php.net/downloads) on PATH, outside the repository, which runs the built-in's program; only its built-in extensions are used",
    )]
}

/// The default composition of the `githubnext/projections-laravel` library's routing stages, run by its program; a
/// revision with no route file or routing registration, and inputs that name no application, is absent here, as the
/// library finds it, so it needs no PHP.
pub fn collect(cx: &Context) -> Result<Value> {
    if without_routes(cx)? {
        return Ok(json!({
            "protocolVersion": 0,
            "schema": SCHEMA,
            "entities": [],
            "relationships": [],
            "presence": "absent",
            "metadata": {
                "framework": "laravel",
                "authority": "Laravel route files, evaluated statically by Projections",
                "applications": [],
                "unresolved": 0,
                "limitations": LIMITATIONS,
            },
        }));
    }
    projections_extractor_php_runtime::run(cx, &PROGRAM)
}

/// Whether the revision has none of the route files and registrations the library finds when the inputs name no
/// application (the subject's anchors, recorded as the library records them). Inputs that name one are the program's to
/// check and read.
fn without_routes(cx: &Context) -> Result<bool> {
    if cx.definition()["inputs"].get("application").is_some() {
        return Ok(false);
    }
    // Every route file and registration the library reads matches an anchor; when one does, the program reads them.
    let files = cx.files()?.to_vec();
    for anchor in ANCHORS {
        let glob = projections_extractor_sdk::glob(anchor)?;
        if files.iter().any(|file| glob.is_match(file)) {
            return Ok(false);
        }
    }
    // Absent, as the library records it: each anchor missing.
    Ok(!cx.subject_matches_any(&ANCHORS, &files)?)
}

/// That every entity reads as a signature, as the `api` renderer shows it.
fn validate(value: &Value) -> Result<()> {
    let entities = value["entities"].as_array().into_iter().flatten();
    anyhow::ensure!(
        entities.into_iter().all(|entity| entity["data"]["signature"].is_string()),
        "Every Laravel route, middleware and unresolved declaration must have `data.signature`"
    );
    Ok(())
}
