//! Pipeline: the steps that turn a revision's TypeScript files into the extraction. [`defaults`] is the
//! `nestjs-routes` built-in; an extension is the defaults with stages of its own put before or after a named one, or
//! one replaced.

use crate::{Options, Routing, nest_packages};
use projections_extractor_sdk::pipeline;

/// Finds each TypeScript file to read and reads it.
pub const STAGE_FILES: &str = "nestjs-routes/files";
/// Scans each file for its imports, classes and the calls that configure an application.
pub const STAGE_SCAN: &str = "nestjs-routes/scan";
/// Reads the controllers and modules NestJS's decorators declare (the packages its stage is made with name where they
/// come from).
pub const STAGE_CONTROLLERS: &str = "nestjs-routes/controllers";
/// Reads each controller's and handler's path built from static values: string enum members, `const` strings and
/// template literals of them, in the repository's own modules.
pub const STAGE_VALUES: &str = "nestjs-routes/values";
/// Finds each application, its global prefix and versioning, and the paths `RouterModule.register` gives modules.
pub const STAGE_APPLICATIONS: &str = "nestjs-routes/applications";
/// Resolves each controller's handlers to their routes, or lists them as unresolved.
pub const STAGE_ROUTES: &str = "nestjs-routes/routes";
/// Draws the routes and unresolved declarations as entities.
pub const STAGE_ENTITIES: &str = "nestjs-routes/entities";

/// The family of [`Routing`]s, whatever context they borrow.
pub enum Routings {}

impl pipeline::State for Routings {
    type At<'c> = Routing<'c>;
}

/// One named step of a composition.
pub type Stage = pipeline::Stage<Routings>;

/// An ordered composition: one naming a stage it lacks, or with two stages of one name, fails before any stage runs.
pub type Pipeline = pipeline::Pipeline<Routings>;

/// The files stage ([`STAGE_FILES`]): each TypeScript file `sources` selects, or discovery finds ([`Options`]).
pub fn files(sources: Option<Vec<String>>) -> Stage {
    Stage::new(STAGE_FILES, move |routing| routing.read_files(sources.as_deref()))
}

/// The scan stage ([`STAGE_SCAN`]): each file scanned.
pub fn scan_stage() -> Stage {
    Stage::new(STAGE_SCAN, |routing| routing.scan())
}

/// The controllers stage ([`STAGE_CONTROLLERS`]): each file's controllers and modules, NestJS's decorators those
/// imported from `packages` ([`nest_packages`], with a team's own package that re-exports them).
pub fn controllers_stage(packages: Vec<String>) -> Stage {
    Stage::new(STAGE_CONTROLLERS, move |routing| routing.read_controllers(&packages))
}

/// The values stage ([`STAGE_VALUES`]): each path built from static values, read.
pub fn values_stage() -> Stage {
    Stage::new(STAGE_VALUES, |routing| routing.read_values())
}

/// The applications stage ([`STAGE_APPLICATIONS`]): each application's configuration, with the global prefix
/// `global_prefix` sets in place of the code's ([`Options::global_prefix`]), NestJS's calls those imported from
/// `packages` ([`nest_packages`], with a team's own) or `@nestjs/core`.
pub fn applications(global_prefix: Option<String>, packages: Vec<String>) -> Stage {
    Stage::new(STAGE_APPLICATIONS, move |routing| {
        routing.configure(global_prefix.as_deref(), &packages)
    })
}

/// The routes stage ([`STAGE_ROUTES`]): each route, resolved.
pub fn routes_stage() -> Stage {
    Stage::new(STAGE_ROUTES, |routing| routing.resolve())
}

/// The entities stage ([`STAGE_ENTITIES`]): each route and what couldn't be resolved, drawn.
pub fn entities_stage() -> Stage {
    Stage::new(STAGE_ENTITIES, |routing| routing.draw())
}

/// The `nestjs-routes` built-in: its stages, in order, the files and applications stages given [`Options`], and the
/// controllers and applications stages [`nest_packages`].
pub fn defaults(options: &Options) -> Pipeline {
    Pipeline::from(vec![
        files(options.sources.clone()),
        scan_stage(),
        controllers_stage(nest_packages()),
        values_stage(),
        applications(options.global_prefix.clone(), nest_packages()),
        routes_stage(),
        entities_stage(),
    ])
}
