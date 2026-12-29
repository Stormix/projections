//! Phoenix routes: the route table a Phoenix application's router declares, read without compiling the application, Mix
//! or its dependencies.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! Elixir library `Projections.Phoenix` (`packages/extractors/sdk-elixir/phoenix`), and its extraction is that library's
//! default composition, run by its program (`packages/extractors/sdk-elixir/cmd/phoenix-routes`) as a custom extractor
//! that composes its own routing macros on top runs it. This crate describes it, and runs the program with the
//! machine's Elixir; a revision without an application's router has no routes, which needs no Elixir. It reads the
//! router as text and never runs the examined repository's code, so it needs no `--trust`.

use anyhow::{Result, ensure};
use projections_extractor_elixir_support::paths;
use projections_extractor_elixir_support::program::{ELIXIR, Program};
use projections_extractor_sdk::{Context, Descriptor, Diagnostic, Trust, exported, fail, strings, text};
use serde_json::{Value, json};

pub const ID: &str = "phoenix-routes";

/// The extraction schema.
const SCHEMA: &str = "api/v0";

/// The routers discovered without `inputs.router`: the subject, which a revision without them lacks.
const DISCOVERED: &str = "**/lib/*_web/router.ex";

/// What an extraction says it is not: the library's `Projections.Phoenix.limitations/0`, which the goldens hold it to
/// (`tests/fixtures/goldens/absent.json`).
pub const LIMITATIONS: [&str; 5] = [
    "The routes the router module declares, read statically: routes another library's macros add (live_dashboard and the like), routes built from computed values (a for loop over a literal list is expanded), and a forwarded plug's own routes are listed as unresolved or as their forward, not expanded.",
    "Conditions such as `if Application.compile_env(:app, :dev_routes)` are recorded as written, not evaluated: a route under one is listed with it. Routes in another macro's block are listed with that macro as their condition.",
    "Helper names are recorded where an `as:` option gives them, prefixed by their scopes'; Phoenix's default helper names aren't derived.",
    "Aliases are joined as the scopes write them; `alias` directives in the router module aren't expanded.",
    "Routes are listed by path, not in the order Phoenix matches them.",
];

/// Directories whose routers describe other applications, which the library leaves out (its `@ignored`).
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

/// The built-in's program, which composes `Projections.Phoenix`'s `defaults`. Interim, as the bridge that runs it is
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAM: Program = Program {
    id: ID,
    libraries: &["elixir", "phoenix"],
    schema: SCHEMA,
    validate,
};

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Phoenix routes",
        description: "A Phoenix router: each route's verb, path, controller or LiveView action and pipelines",
        schema: SCHEMA,
        renderer: "api",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({
            "router": "Router file or files; otherwise discovers each application's lib/<app>_web/router.ex",
        }),
        template_inputs: None,
        template_execution: None,
        detects: &["lib/*_web/router.ex", "**/lib/*_web/router.ex"],
    }
}

/// Reading a router runs only the machine's Elixir and the program, never the repository's code.
pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let routers = named(inputs, &["router"]);
    if routers.is_empty() {
        under(".", &["**/lib/*_web/router.ex", "**/lib/*_web/router/**"])
    } else {
        routers
    }
}

/// The programs this extractor runs, which `projections doctor` and `explore` check are installed: the machine's
/// Elixir, which runs its program.
pub fn programs(_inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    vec![projections_extractor_sdk::Program::fixed(
        ELIXIR,
        "install Elixir 1.16 or newer, on Erlang/OTP 25 or newer (https://elixir-lang.org/install.html), on PATH outside the repository, which runs the built-in's program",
    )]
}

/// The default composition of the `Projections.Phoenix` library's stages, run by its program; a revision without an
/// application's router, or without any router `inputs.router` declares, is absent here, as the library finds it, so it
/// needs no Elixir.
pub fn collect(cx: &Context) -> Result<Value> {
    // Checked here too, as the program checks it, so an invalid input fails the same way without Elixir.
    let absent = match check_router(&cx.definition()["inputs"])? {
        None => without_routers(cx)?,
        Some(router) => without_declared(cx, &router)?,
    };
    if let Some(absent) = absent {
        return Ok(absent);
    }
    projections_extractor_elixir_support::program::run(cx, &PROGRAM)
}

/// The extraction of a revision without an application's router to discover, as the library writes it.
fn without_routers(cx: &Context) -> Result<Option<Value>> {
    if cx.files()?.iter().any(|file| !ignored(file) && discovered(file)) {
        return Ok(None);
    }
    // Records the subject's absence, as the library does: no application has a router.
    cx.subject_matches(DISCOVERED, &[])?;
    empty().map(Some)
}

/// The extraction of a revision that has none of the routers `router` declares, as the library writes it: each is a
/// missing input, named by its path in the project (`Projections.Elixir.Paths.normalize/1`). `None` when one exists.
/// Each is checked as the subject, as the library checks it, in the scope as expanded or as declared.
fn without_declared(cx: &Context, router: &[String]) -> Result<Option<Value>> {
    let anchors: Vec<String> = router.iter().map(|path| normalized(path)).collect();
    let mut found = false;
    for anchor in &anchors {
        found |= cx.subject_exists(anchor)?;
    }
    if found {
        return Ok(None);
    }
    for anchor in &anchors {
        cx.missing_input(anchor);
    }
    empty().map(Some)
}

/// `path`, which stays inside the project ([`paths::leaves_project`]), as the library normalizes it
/// (`Projections.Elixir.Paths.normalize/1`): `.` and empty segments dropped, each `..` resolved, `.` for the project.
fn normalized(path: &str) -> String {
    let separators: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    let mut kept: Vec<&str> = Vec::new();
    for segment in path.split(separators) {
        match segment {
            "" | "." => {}
            ".." => {
                kept.pop();
            }
            segment => kept.push(segment),
        }
    }
    if kept.is_empty() { ".".to_owned() } else { kept.join("/") }
}

/// The extraction with no routes, as the library writes it.
fn empty() -> Result<Value> {
    let extraction = json!({
        "protocolVersion": 0,
        "schema": SCHEMA,
        "entities": [],
        "relationships": [],
        "metadata": {
            "framework": "phoenix",
            "authority": "Phoenix router, evaluated statically by Projections",
            "routers": [],
            "unresolved": 0,
            "limitations": LIMITATIONS,
        },
    });
    exported(extraction, SCHEMA)
}

/// `inputs.router`, the router files to read, or `None` to find them; failing as the program does (the library's
/// `Projections.Phoenix.Options.read/1`) when it doesn't name at least one, each a nonempty string without NULs inside
/// the project.
fn check_router(inputs: &Value) -> Result<Option<Vec<String>>> {
    let router = match inputs.get("router") {
        None => return Ok(None),
        Some(Value::String(path)) => vec![path.clone()],
        Some(value) => strings(value, "inputs.router").map_err(|error| invalid_router(&error))?,
    };
    (|| {
        for path in &router {
            text(&json!(path), "inputs.router")?;
        }
        ensure!(!router.is_empty(), "inputs.router must name at least one router file");
        for path in &router {
            ensure!(
                !paths::leaves_project(path),
                "inputs.router must stay inside the project, and `{path}` leaves it"
            );
        }
        Ok(())
    })()
    .map_err(|error| invalid_router(&error))?;
    Ok(Some(router))
}

/// The failure of an `inputs.router` that doesn't name router files, for `error`.
fn invalid_router(error: &anyhow::Error) -> anyhow::Error {
    fail(
        "inputs.router doesn't name router files: name each router to read, such as lib/shop_web/router.ex, or leave it out to find them",
        Some(Diagnostic::new(format!("{error:#}"))),
    )
}

/// Whether `path` is an application's router, `[<app>/]lib/<name>_web/router.ex`.
fn discovered(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    matches!(parts.as_slice(), [.., "lib", web, "router.ex"] if web.ends_with("_web") && web.len() > 4)
}

/// Whether `path` is under a folder whose routers describe other applications (tests, dependencies, build output).
fn ignored(path: &str) -> bool {
    path.split('/').rev().skip(1).any(|segment| IGNORED.contains(&segment))
}

/// Nothing beyond its envelope: an `api/v0` extraction's items are checked when the runner reads it.
fn validate(_value: &Value) -> Result<()> {
    Ok(())
}
