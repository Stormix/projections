//! The core of the `nestjs-routes` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: the routes a NestJS application's controllers declare, read from their TypeScript source without Node,
//! the TypeScript compiler, the repository's `node_modules` or running the application, as `api/v0`.
//!
//! A controller is a class `@nestjs/common`'s `@Controller` decorates; each method a request method decorator (`@Get`,
//! `@Post`, `@Put`, `@Patch`, `@Delete`, `@Options`, `@Head`, `@All`, `@Search`, `@Sse` and the WebDAV ones) decorates
//! is a handler, whose routes are its paths joined as NestJS's router joins them: the global prefix the application's
//! `setGlobalPrefix` sets (unless an exclusion matches), the URI version `enableVersioning` and `@Version` give, the
//! path `RouterModule.register` gives the controller's module, the controller's path and the handler's. A controller's
//! or handler's path built from static values (string enum members, `const` strings and template literals of them, in
//! the repository's own modules) is read without running anything ([`values`]); any other argument that isn't a literal
//! (a call, a concatenation, a spread) is never evaluated: a handler whose path depends on one is listed as unresolved,
//! with its request method, the rest of its path and its guards.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Routing`]: [`STAGE_FILES`] reads each
//! TypeScript file, [`STAGE_SCAN`] scans it ([`scan()`]), [`STAGE_CONTROLLERS`] reads its controllers and modules,
//! [`STAGE_VALUES`] reads the paths built from static values, [`STAGE_APPLICATIONS`] each application's configuration,
//! [`STAGE_ROUTES`] resolves routes and [`STAGE_ENTITIES`] draws them. A team's convention is a stage of its own; [`run`]
//! runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_nestjs_routing::{Controller, Nest, STAGE_CONTROLLERS, Stage, defaults, nest_packages};
//!
//! fn main() -> std::process::ExitCode {
//!     // `@ApiController('reports')` is the team's controller decorator: NestJS's `@Controller` and its API key guard.
//!     let api_controllers = Stage::new("api-controllers", |routing| {
//!         for file in &routing.files {
//!             let nest = Nest::of(&file.scanned.imports, &nest_packages());
//!             for class in &file.scanned.classes {
//!                 if let Some(decorator) = class.decorators.iter().find(|decorator| decorator.name == "ApiController") {
//!                     let mut controller = Controller::with(&file.path, class, &nest, decorator);
//!                     controller.enhancers.guards.insert(0, "ApiKeyGuard".to_owned());
//!                     routing.controllers.push(controller);
//!                 }
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_nestjs_routing::run(|options| defaults(options).after(STAGE_CONTROLLERS, [api_controllers]))
//! }
//! ```

pub mod application;
mod build;
mod configuration;
pub mod constants;
pub mod controllers;
mod failure;
mod inheritance;
pub mod lexer;
pub mod modules;
mod options;
pub mod pipeline;
pub mod routes;
pub mod scan;
pub mod sources;
mod stages;
pub mod syntax;
pub mod values;

pub use application::{Application, Exclusion, GlobalPrefix, Setting, Unread, Versioning};
pub use build::{entities, signature};
pub use controllers::{
    Controller, Enhancers, Handler, METHODS, NEST_COMMON, NEST_CORE, Nest, Paths, Redirect, Status, Version, Versions, nest_packages,
};
pub use modules::{Module, ModulePath};
pub use options::{Options, global_prefix, options};
pub use pipeline::{
    Pipeline, Routings, STAGE_APPLICATIONS, STAGE_CONTROLLERS, STAGE_ENTITIES, STAGE_FILES, STAGE_ROUTES, STAGE_SCAN, STAGE_VALUES, Stage,
    applications, controllers_stage, defaults, entities_stage, files, routes_stage, scan_stage, values_stage,
};
pub use routes::{Route, Unresolved};
pub use scan::{Call, Class, Constant, Decorator, Enum, Export, Function, Import, Method, Parameter, Problem, Scanned, scan};
pub use syntax::Expr;
pub use values::Values;

use anyhow::Result;
use projections_extractor_sdk::{Context, Diagnostic};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "nestjs-routes";

/// What the reader always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 9] = [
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

/// One TypeScript file, as the files stage reads it and the scan stage scans it.
pub struct SourceFile {
    pub path: String,
    pub source: String,
    /// What it declares, by [`STAGE_SCAN`]: empty until then, and for a file that can't be tokenized.
    pub scanned: Scanned,
}

/// What stages share: the revision they read, its files, the controllers, modules and applications they declare, and
/// the routes, unresolved declarations, entities and metadata drawn from them.
pub struct Routing<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// Each TypeScript file read, by [`STAGE_FILES`], and what it declares, by [`STAGE_SCAN`].
    pub files: Vec<SourceFile>,
    /// Whether [`STAGE_FILES`] found the files by discovery, given no selection: the subject is then the files that
    /// declare a controller, and a revision without one is absent. A selection decides presence as it's read.
    pub discovered: bool,
    /// The controllers the files declare, by [`STAGE_CONTROLLERS`].
    pub controllers: Vec<Controller>,
    /// The modules the files declare, by [`STAGE_CONTROLLERS`].
    pub modules: Vec<Module>,
    /// Each application and its configuration, by [`STAGE_APPLICATIONS`].
    pub applications: Vec<Application>,
    /// The paths `RouterModule.register` gives modules, by [`STAGE_APPLICATIONS`].
    pub module_paths: Vec<ModulePath>,
    /// Each controller's routes, by [`STAGE_ROUTES`].
    pub routes: Vec<Route>,
    /// What couldn't be read, by [`STAGE_APPLICATIONS`] and [`STAGE_ROUTES`].
    pub unresolved: Vec<Unresolved>,
    /// The extraction's entities, by [`STAGE_ENTITIES`].
    pub entities: Vec<Value>,
    /// More metadata of the extraction, beside its framework, applications, controllers, unresolved count and
    /// limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Routing<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Routing {
            cx,
            files: Vec::new(),
            discovered: false,
            controllers: Vec::new(),
            modules: Vec::new(),
            applications: Vec::new(),
            module_paths: Vec::new(),
            routes: Vec::new(),
            unresolved: Vec::new(),
            entities: Vec::new(),
            metadata: Map::new(),
        }
    }

    /// The files stage: each TypeScript file `sources` selects ([`Options::sources`], checked as `inputs.sources` is), or
    /// discovery finds, and its source. A file named as TypeScript that isn't UTF-8 (an MPEG transport stream video
    /// segment, `seg_000.ts`) isn't TypeScript source: it's left out and listed in `metadata.skipped` with why, and one
    /// that isn't a video is a warning too, in case it's a controller saved in another encoding.
    pub fn read_files(&mut self, sources: Option<&[String]>) -> Result<()> {
        let (paths, skipped) = sources::select(self.cx, sources)?;
        self.discovered = sources.is_none();
        for path in skipped {
            let extension = path.rsplit_once('.').map_or("", |(_, extension)| extension);
            let message = format!("not read: nestjs-routes reads TypeScript controllers (.ts, .mts, .cts), not .{extension}");
            self.cx.warn(Diagnostic::new(message).at(&path, None));
        }
        let mut not_typescript = Vec::new();
        for path in paths {
            let bytes = self
                .cx
                .read_bytes(&path, constants::MAX_SOURCE_BYTES)
                .map_err(|error| failure::failing("A TypeScript source file can't be read", Some(&path), error))?;
            let source = match String::from_utf8(bytes) {
                Ok(source) => source,
                Err(error) => {
                    let reason = sources::not_typescript(error.as_bytes());
                    if reason == sources::NOT_UTF8 {
                        let message = "skipped, as it isn't UTF-8 text: save it as UTF-8 if it is TypeScript source";
                        self.cx.warn(Diagnostic::new(message).at(&path, None));
                    }
                    not_typescript.push(json!({"file": path, "reason": reason}));
                    continue;
                }
            };
            self.files.push(SourceFile {
                path,
                source,
                scanned: Scanned::default(),
            });
        }
        if !not_typescript.is_empty() {
            self.metadata.insert("skipped".into(), json!(not_typescript));
        }
        Ok(())
    }

    /// The scan stage: what each file declares. Every file is scanned, whether or not it names NestJS: a helper that
    /// configures the application (`configure(app)`) or a base class a controller extends needn't. A file that can't be
    /// tokenized is skipped, and an import that can't be read is left out, each with a warning.
    pub fn scan(&mut self) -> Result<()> {
        for file in &mut self.files {
            match scan::scan(&file.source) {
                Ok(scanned) => file.scanned = scanned,
                Err(error) => self
                    .cx
                    .warn(Diagnostic::new(format!("skipped, as it can't be tokenized: {error}")).at(&file.path, None)),
            }
            for problem in &file.scanned.problems {
                self.cx
                    .warn(Diagnostic::new(problem.message.clone()).at(&file.path, Some(problem.line as u64)));
            }
        }
        Ok(())
    }

    /// The controllers stage: the controllers and modules each file declares with NestJS's decorators, each
    /// controller with the handlers it inherits.
    pub fn read_controllers(&mut self, packages: &[String]) -> Result<()> {
        for file in &self.files {
            let nest = Nest::of(&file.scanned.imports, packages);
            for class in &file.scanned.classes {
                self.controllers.extend(Controller::read(&file.path, class, &nest));
            }
            self.modules.extend(modules::modules(&file.path, &file.scanned, &nest));
        }
        self.inherit(packages);
        Ok(())
    }

    /// The entities stage: each route and unresolved declaration; IDs name applications when there are several.
    pub fn draw(&mut self) -> Result<()> {
        self.entities = build::entities(&self.routes, &self.unresolved, self.applications.len());
        Ok(())
    }

    /// The extraction: the entities, and metadata naming the framework, each application and its configuration, each
    /// controller, how many declarations weren't read (with a diagnostic when any weren't) and the limitations.
    fn extraction(self) -> Value {
        let unresolved = self.unresolved.len();
        if unresolved > 0 {
            self.cx.diagnose(&format!(
                "{unresolved} routing declarations weren't read; they are listed as unresolved entities"
            ));
        }
        let controllers: Vec<Value> = self
            .controllers
            .iter()
            .map(|controller| json!({"file": controller.file, "class": controller.class}))
            .collect();
        let mut metadata = self.metadata;
        metadata.insert("framework".into(), json!("nestjs"));
        metadata.insert(
            "authority".into(),
            json!("NestJS controllers' decorators, read statically by Projections"),
        );
        metadata.insert(
            "applications".into(),
            json!(self.applications.iter().map(stages::describe).collect::<Vec<_>>()),
        );
        metadata.insert("controllers".into(), json!(controllers));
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

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut routing = Routing::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut routing)?;
    }
    if routing.discovered {
        // Discovered, the subject is the files that declare a controller: a revision without one (before the
        // application had any) is absent.
        let declaring: Vec<String> = routing.controllers.iter().map(|controller| controller.file.clone()).collect();
        cx.subject_matches_any(&sources::DISCOVERED, &declaring)?;
    }
    Ok(routing.extraction())
}

/// Runs `pipeline` as an extractor process: reads the request on stdin and writes the extraction on stdout (see
/// [`projections_extractor_sdk::run`]).
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}
