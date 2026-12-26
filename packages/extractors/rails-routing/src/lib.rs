//! The core of the `rails-routes` built-in, public so a team composes its own routing conventions on top of it rather
//! than fork it: the route table a Rails application's `config/routes.rb` declares, read without running Ruby or
//! booting the application, as `api/v0`.
//!
//! The routing DSL is evaluated as ActionDispatch's `Mapper` evaluates it, so resources, namespaces, scopes, shallow
//! nesting, concerns and `draw` expand to the routes, names and controllers `bin/rails routes` prints. Anything that
//! needs the running application (routes added by gems, computed arguments, loops) is listed as unresolved rather than
//! guessed.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Routing`], each made by its factory, the
//! definition's inputs read once into [`options::Options`] ([`options()`]): [`STAGE_FILES`] ([`files`]) finds each
//! application's routes file, [`STAGE_EVALUATE`] ([`evaluate_stage`]) evaluates it with the routing [`Dsl`] it's given and
//! [`STAGE_ENTITIES`] ([`entities_stage`]) draws its routes. A team's routing helpers are methods of its own in that DSL
//! ([`Dsl::define`], with [`Mapper::expand`], [`Mapper::scope_block`] and [`Mapper::constraints_block`]), given to the
//! evaluate stage in place of Rails' own; [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_rails_routing::{Dsl, Method, Options, STAGE_EVALUATE, defaults, evaluate_stage};
//!
//! fn main() -> std::process::ExitCode {
//!     // `api_version 2 do … end` is the team's helper for a versioned scope.
//!     let mut dsl = Dsl::rails();
//!     dsl.define(
//!         "api_version",
//!         Method::new(|mapper, expr, call, _| {
//!             let version = call.positional().next().map(|v| v.text.clone()).unwrap_or_default();
//!             let body = call.block.as_ref().map_or(&[][..], |block| &block.body[..]);
//!             let options = Options::from_ruby(&format!("path: \"v{version}\", module: \"v{version}\""))?;
//!             mapper.scope_block(expr, &options, None, body)
//!         }),
//!     );
//!     projections_extractor_rails_routing::run(|options| defaults(options).replace(STAGE_EVALUATE, evaluate_stage(dsl)))
//! }
//! ```

mod build;
mod extract;
mod failure;
mod mapper;
pub mod options;
mod pipeline;
mod resource;
mod scope;

pub use build::{entities as route_entities, signature};
pub use extract::{EXTRACTOR, Evaluated, LIMITATIONS, RoutesFile, Routing, api_only, application_root, extract, run};
pub use mapper::{Dsl, Mapper, Method, Options, Route, Scope, Unresolved};
pub use options::options;
pub use pipeline::{
    Pipeline, Routings, STAGE_ENTITIES, STAGE_EVALUATE, STAGE_FILES, Stage, defaults, entities_stage, evaluate_stage, files,
};
pub use projections_extractor_ruby_support::{Arg, Block, Call, Expr, Kind, Stmt, SyntaxError, inflect::Inflections, parse};

use anyhow::Result;
use std::rc::Rc;

/// What a routes file, or one it draws, that doesn't parse fails with.
const UNPARSED: &str = "A routes file doesn't parse as Ruby: fix it, or report it if Ruby runs it";

/// Reads a repository-relative file, `None` when it doesn't exist.
pub type Read<'a> = dyn Fn(&str) -> Result<Option<String>> + 'a;

/// One application's routes file and how to read the files it draws.
pub struct Application<'a> {
    /// The application's root directory, `""` or ending in `/`.
    pub root: &'a str,
    pub path: &'a str,
    pub source: &'a str,
    pub api_only: bool,
    pub inflections: &'a Inflections,
    pub read: &'a Read<'a>,
}

/// The routes and unresolved declarations of one application, with Rails' routing DSL.
pub fn evaluate(application: &Application) -> Result<(Vec<Route>, Vec<Unresolved>)> {
    let (routes, unresolved, _) = evaluate_scoped(application, &Dsl::rails())?;
    Ok((routes, unresolved))
}

/// One application's routes, unresolved declarations and constrained scopes.
pub type Scoped = (Vec<Route>, Vec<Unresolved>, Vec<Rc<Scope>>);

/// The statements of each `routes.draw` (or `append`/`prepend`) block,
/// wherever it is: some applications draw inside another block.
fn draw_blocks(statements: &[Stmt]) -> Vec<&[Stmt]> {
    let mut blocks = Vec::new();
    for statement in statements {
        match statement {
            Stmt::Expr(expr) => {
                let Some(call) = expr.call() else { continue };
                let Some(block) = &call.block else { continue };
                let routes = call.receiver.as_deref().is_some_and(|r| r.text.ends_with("routes"));
                if routes && matches!(call.name.as_str(), "draw" | "append" | "prepend") {
                    blocks.push(block.body.as_slice());
                } else {
                    blocks.extend(draw_blocks(&block.body));
                }
            }
            Stmt::If { then, otherwise, .. } => {
                blocks.extend(draw_blocks(then));
                blocks.extend(draw_blocks(otherwise));
            }
            Stmt::Other { .. } => {}
        }
    }
    blocks
}

/// The routes, unresolved declarations and constrained scopes of one application, evaluated with `dsl`.
pub fn evaluate_scoped(application: &Application, dsl: &Dsl) -> Result<Scoped> {
    let statements = parse(application.source, application.path).map_err(|error| failure::unparsed(UNPARSED, application.path, error))?;
    let blocks = draw_blocks(&statements);
    if blocks.is_empty() {
        return Err(projections_extractor_sdk::fail(
            "A routes file has no routes.draw block: name the routes files to read with inputs.routes",
            Some(projections_extractor_sdk::Diagnostic::new("it isn't a Rails routes file").at(application.path, None)),
        ));
    }
    let directory = application.path.rsplit_once('/').map_or("", |(d, _)| d);
    let load = |name: &str| -> Result<Option<(String, Vec<Stmt>)>> {
        let path = if directory.is_empty() {
            format!("routes/{name}.rb")
        } else {
            format!("{directory}/routes/{name}.rb")
        };
        match (application.read)(&path)? {
            Some(source) => {
                let statements = parse(&source, &path).map_err(|error| failure::unparsed(UNPARSED, &path, error))?;
                Ok(Some((path, statements)))
            }
            None => Ok(None),
        }
    };
    let mut mapper = Mapper::new(application.path, application.inflections, application.api_only, &load, dsl);
    for block in blocks {
        mapper.run(block)?;
    }
    Ok((mapper.routes, mapper.unresolved, mapper.scopes))
}

/// The entities of one application's routes, with Rails' routing DSL, and how many declarations are unresolved.
pub fn entities(application: &Application) -> Result<(Vec<serde_json::Value>, usize)> {
    let (routes, unresolved, scopes) = evaluate_scoped(application, &Dsl::rails())?;
    let app = application.root.trim_end_matches('/');
    Ok((route_entities(app, &routes, &unresolved, &scopes), unresolved.len()))
}
