//! The core of the `phoenix-routes` built-in, public so a team composes its own routing macros on top of it rather
//! than fork it: the route table a Phoenix application's router declares, read without Elixir, Mix or compiling the
//! application, as `api/v0`.
//!
//! The router's macros are evaluated as `Phoenix.Router` evaluates them, so scopes, `pipe_through`, `resources` (with
//! `only:`, `except:`, singletons and nesting), `live`, `live_session` and `forward` expand to the routes
//! `mix phx.routes` prints, each with the pipelines it goes through. Anything that needs the compiled application
//! (another library's route macros, computed arguments) is listed as unresolved rather than guessed.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Routing`], each made by its factory: [`files`]
//! ([`STAGE_FILES`]) finds and reads each router file ([`Options::router`]), [`evaluate`] ([`STAGE_EVALUATE`])
//! evaluates its router modules with the router [`Dsl`] and [`entities_stage`] ([`STAGE_ENTITIES`]) draws their routes.
//! The definition's inputs are read once, into [`Options`], and a stage gets its part when it's made. A team's routing
//! macros are macros of its own in that DSL ([`Dsl::define`], built from
//! [`Evaluator::expand`], [`Evaluator::scope`] and the other macros' evaluations), given to the evaluate stage it makes
//! in place of the built-in's ([`STAGE_EVALUATE`]); [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_phoenix_routing::{Dsl, Macro, STAGE_EVALUATE, defaults, evaluate};
//!
//! fn main() -> std::process::ExitCode {
//!     // `health_check` is the team's macro for the route every service has.
//!     let mut dsl = Dsl::phoenix();
//!     dsl.define(
//!         "health_check",
//!         Macro::new(|evaluator, call, scope| {
//!             let health = r#"get "/up", MyAppWeb.HealthController, :show"#;
//!             if let Err(error) = evaluator.expand(call.statement, health, scope) {
//!                 evaluator.unresolved(call.statement, error.to_string(), scope);
//!             }
//!         }),
//!     );
//!     projections_extractor_phoenix_routing::run(|options| defaults(options).replace(STAGE_EVALUATE, evaluate(dsl)))
//! }
//! ```

mod build;
mod failure;
mod options;
pub mod pipeline;
mod router;

pub use build::{entities, signature};
pub use options::{Options, options};
pub use pipeline::{Routings, STAGE_ENTITIES, STAGE_EVALUATE, STAGE_FILES, Stage, defaults, entities_stage, evaluate, files};
pub use projections_extractor_elixir_support::{Arg, Block, Call, Expr, Kind, SyntaxError, parse};
pub use router::{
    Dsl, Evaluator, Invocation, LiveSession, Macro, Pipeline, Route, Router, Scope, Target, Unresolved, resource_name, routers,
    routers_with, underscore,
};

use anyhow::{Result, bail};
use projections_extractor_sdk::{Context, Diagnostic, fail};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "phoenix-routes";

/// What the reader always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 5] = [
    "The routes the router module declares, read statically: routes another library's macros add (live_dashboard and the like), routes built from computed values (a for loop over a literal list is expanded), and a forwarded plug's own routes are listed as unresolved or as their forward, not expanded.",
    "Conditions such as `if Application.compile_env(:app, :dev_routes)` are recorded as written, not evaluated: a route under one is listed with it. Routes in another macro's block are listed with that macro as their condition.",
    "Helper names are recorded where an `as:` option gives them, prefixed by their scopes'; Phoenix's default helper names aren't derived.",
    "Aliases are joined as the scopes write them; `alias` directives in the router module aren't expanded.",
    "Routes are listed by path, not in the order Phoenix matches them.",
];

/// Directories whose routers describe other applications: tests, fixtures, dependencies, build output.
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

/// The routers discovered without `inputs.router`, outside ignored folders.
const DISCOVERED: &str = "**/lib/*_web/router.ex";

/// Whether `path` is an application's router, `[<app>/]lib/<name>_web/router.ex`.
pub fn discovered(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    matches!(parts.as_slice(), [.., "lib", web, "router.ex"] if web.ends_with("_web") && web.len() > 4)
}

/// Whether `path` is under a folder whose routers describe other applications (tests, dependencies, build output).
pub fn ignored(path: &str) -> bool {
    path.split('/').rev().skip(1).any(|segment| IGNORED.contains(&segment))
}

/// What a router's IDs are prefixed with: its application's directory (`apps/shop_web` for
/// `apps/shop_web/lib/shop_web/router.ex`, nothing at the root), and its file's name when it isn't `router.ex`. When
/// several routers read share one, each is prefixed with its module too.
pub fn application(path: &str) -> String {
    let (directory, file) = path.rsplit_once('/').unwrap_or(("", path));
    let root = match directory.rfind("/lib/") {
        Some(index) => &directory[..index],
        None if directory == "lib" || directory.starts_with("lib/") => "",
        None => directory,
    };
    let stem = file.strip_suffix(".ex").unwrap_or(file);
    match (root, stem) {
        (root, "router") => root.to_owned(),
        ("", stem) => stem.to_owned(),
        (root, stem) => format!("{root}/{stem}"),
    }
}

/// The routers a file defines, with Phoenix's router DSL; an error when it defines none.
pub fn read(path: &str, source: &str) -> Result<Vec<Router>> {
    read_with(path, source, &Dsl::phoenix())
}

/// The routers a file defines, evaluated with `dsl`; a failure when it doesn't parse or defines none.
pub fn read_with(path: &str, source: &str, dsl: &Dsl) -> Result<Vec<Router>> {
    let statements = parse(source, path).map_err(|error| {
        let summary = "A router file doesn't parse as Elixir: fix it, or report it if Elixir compiles it";
        match error.downcast_ref::<SyntaxError>() {
            Some(syntax) => fail(summary, Some(Diagnostic::new(&syntax.message).at(path, Some(syntax.line as u64)))),
            None => failure::failing(summary, Some(path), error),
        }
    })?;
    let found = routers_with(&statements, path, dsl);
    if found.is_empty() {
        return Err(fail(
            "A router file defines no Phoenix router: name the routers to read with inputs.router",
            Some(Diagnostic::new("no module in it uses Phoenix.Router (or `use MyAppWeb, :router`)").at(path, None)),
        ));
    }
    Ok(found)
}

/// The arguments `elixir` writes, as a macro would take them (`"/admin", ShopWeb.Admin, as: :admin`): how a macro of
/// a team's own hands a scope or route its arguments.
pub fn arguments(elixir: &str) -> Result<Vec<Arg>> {
    let statements = parse(&format!("arguments {elixir}\n"), "arguments")?;
    match statements.as_slice() {
        [statement] => match statement.local_call() {
            Some(("arguments", args, None)) => Ok(args.to_vec()),
            _ => bail!("`{elixir}` isn't only a macro's arguments"),
        },
        _ => bail!("`{elixir}` isn't only a macro's arguments"),
    }
}

/// One router file, as the files stage reads it.
pub struct RouterFile {
    pub path: String,
    pub source: String,
}

/// What stages share: the revision they read, each router file, the router modules they define (with
/// the file each is in) and the entities and metadata they draw.
pub struct Routing<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// Each router file, by [`STAGE_FILES`].
    pub files: Vec<RouterFile>,
    /// Each router module the files define and the path of its file, by [`STAGE_EVALUATE`].
    pub routers: Vec<(String, Router)>,
    /// The extraction's entities, by [`STAGE_ENTITIES`].
    pub entities: Vec<Value>,
    /// More metadata of the extraction, beside its framework, routers, unresolved count and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Routing<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Routing {
            cx,
            files: vec![],
            routers: vec![],
            entities: vec![],
            metadata: Map::new(),
        }
    }

    /// The router files to read: those `router` selects ([`Options::router`]) that the revision has, or every
    /// application's.
    fn router_files(&self, router: Option<&[String]>) -> Result<Vec<String>> {
        let cx = self.cx;
        let selected = match router {
            Some(selected) => {
                options::check_router(selected)?;
                selected.to_vec()
            }
            None => {
                let found: Vec<String> = cx.files()?.iter().filter(|f| !ignored(f) && discovered(f)).cloned().collect();
                // A revision without any (before the application was added) has no routes.
                cx.subject_matches(DISCOVERED, &found)?;
                return Ok(found);
            }
        };
        let mut present = Vec::new();
        for path in selected {
            // A revision before the router existed has no routes.
            if cx.subject_exists(&path)? {
                present.push(path);
            } else {
                // A declared one the revision lacks is a missing input even when another is there.
                cx.missing_input(&path);
            }
        }
        Ok(present)
    }

    /// The files stage: each router file `router` selects ([`Options::router`]), or every application's, and its
    /// source.
    pub fn read_files(&mut self, router: Option<&[String]>) -> Result<()> {
        for path in self.router_files(router)? {
            let source = self.cx.read_source(&path).map_err(|error| {
                failure::failing(
                    "A router file can't be read: save it as UTF-8, at most 32 MiB, or name the routers to read with inputs.router",
                    Some(&path),
                    error,
                )
            })?;
            self.files.push(RouterFile { path, source });
        }
        Ok(())
    }

    /// The evaluate stage: the router modules each file defines, evaluated with `dsl`; a file that defines none fails.
    pub fn evaluate(&mut self, dsl: &Dsl) -> Result<()> {
        for file in &self.files {
            for router in read_with(&file.path, &file.source, dsl)? {
                self.routers.push((file.path.clone(), router));
            }
        }
        Ok(())
    }

    /// The entities stage: each router's routes, pipelines, live sessions and unresolved declarations. Routers that share
    /// an application (two in one `lib`, or two modules in one file) are told apart by module.
    pub fn draw(&mut self) -> Result<()> {
        let apps: Vec<String> = self.routers.iter().map(|(path, _)| application(path)).collect();
        let mut shared: BTreeMap<&str, usize> = BTreeMap::new();
        for app in &apps {
            *shared.entry(app.as_str()).or_default() += 1;
        }
        for (app, (_, router)) in apps.iter().zip(&self.routers) {
            let prefix = match (shared[app.as_str()], app.is_empty()) {
                (1, _) => app.clone(),
                (_, true) => router.module.clone(),
                (_, false) => format!("{app}/{}", router.module),
            };
            self.entities.extend(build::entities(&prefix, router));
        }
        Ok(())
    }

    /// The extraction: the entities, and metadata naming the framework, each router, how many declarations weren't
    /// expanded (with a diagnostic when any weren't) and the limitations.
    fn extraction(self) -> Value {
        let unresolved: usize = self.routers.iter().map(|(_, router)| router.unresolved.len()).sum();
        let routers: Vec<Value> = self
            .routers
            .iter()
            .map(|(path, router)| json!({"router": path, "module": router.module}))
            .collect();
        if unresolved > 0 {
            self.cx.diagnose(&format!(
                "{unresolved} routing declarations weren't expanded; they are listed as unresolved entities"
            ));
        }
        let mut metadata = self.metadata;
        metadata.insert("framework".into(), json!("phoenix"));
        metadata.insert("authority".into(), json!("Phoenix router, evaluated statically by Projections"));
        metadata.insert("routers".into(), json!(routers));
        metadata.insert("unresolved".into(), json!(unresolved));
        metadata.insert("limitations".into(), json!(LIMITATIONS));
        json!({
            "protocolVersion": 0,
            "schema": "api/v0",
            "entities": self.entities,
            "relationships": [],
            "metadata": metadata,
        })
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into
/// [`Options`] first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> pipeline::Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut routing = Routing::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut routing)?;
    }
    Ok(routing.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> pipeline::Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests {
    use super::{application, discovered, ignored};

    #[test]
    fn finds_routers_and_names_their_applications() {
        assert!(discovered("lib/shop_web/router.ex"));
        assert!(discovered("apps/shop_web/lib/shop_web/router.ex"));
        assert!(!discovered("lib/_web/router.ex"));
        assert!(!discovered("lib/shop/router.ex"));
        assert!(ignored("deps/phoenix/lib/phoenix_web/router.ex"));
        assert!(!ignored("apps/shop_web/lib/shop_web/router.ex"));
        assert_eq!(application("lib/shop_web/router.ex"), "");
        assert_eq!(application("apps/shop_web/lib/shop_web/router.ex"), "apps/shop_web");
        assert_eq!(application("lib/shop_web/admin_router.ex"), "admin_router");
        assert_eq!(application("web/router.ex"), "web");
    }
}
