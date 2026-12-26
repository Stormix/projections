//! Running a composition: what stages share ([`Routing`]), the default stages' work, and the extraction they make.

use crate::build;
use crate::mapper::{Dsl, Route, Scope, Unresolved};
use crate::options::{self, Options};
use crate::pipeline::Pipeline;
use crate::{Application, evaluate_scoped};
use anyhow::Result;
use projections_extractor_ruby_support::{inflect::Inflections, parse};
use projections_extractor_sdk::Context;
use serde_json::{Map, Value, json};
use std::process::ExitCode;
use std::rc::Rc;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "rails-routes";

/// What the reader always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 5] = [
    "The routes config/routes.rb declares, read statically: routes a gem adds (devise_for and the like), routes built in loops or from computed values, and engines' own routes are listed as unresolved or as their mount, not expanded.",
    "Constraint objects and lambdas, and conditions such as `if Rails.env.development?`, are recorded as written, not evaluated: a route under a condition is listed with it.",
    "Resource names are singularized and pluralized with ActiveSupport's default inflections plus the irregular, uncountable, plural and singular rules the inflections initializer declares.",
    "config.api_only is read from config/application.rb when it is assigned literally.",
    "Routes are listed by path, not in the order Rails matches them.",
];

/// Directories whose routes describe other applications: tests' dummy apps, fixtures, vendored code.
const IGNORED: [&str; 8] = ["test", "tests", "spec", "fixtures", "examples", "vendor", "node_modules", "tmp"];

/// The routes files discovered without `inputs.routes`, outside ignored folders.
const DISCOVERED: &str = "**/config/routes.rb";

/// The application root of a routes file: `web/` for `web/config/routes.rb`.
pub fn application_root(path: &str) -> Option<&str> {
    let root = path.strip_suffix("config/routes.rb")?;
    (root.is_empty() || root.ends_with('/')).then_some(root)
}

fn ignored(path: &str) -> bool {
    path.split('/').rev().skip(1).any(|segment| IGNORED.contains(&segment))
}

/// Whether `config/application.rb` sets `config.api_only = true`.
pub fn api_only(application: &str) -> bool {
    application.lines().any(|line| {
        let line = line.trim();
        line.strip_prefix("config.api_only").is_some_and(|rest| {
            let rest = rest.trim_start();
            rest.strip_prefix('=')
                .is_some_and(|value| value.split('#').next().unwrap_or("").trim() == "true")
        })
    })
}

/// One application's routes file, as the files stage reads it.
pub struct RoutesFile {
    /// The application's root directory, `""` or ending in `/`.
    pub root: String,
    pub path: String,
    pub source: String,
    pub api_only: bool,
    pub inflections: Inflections,
}

/// What one routes file evaluates to: its routes, unresolved declarations and constrained scopes.
pub struct Evaluated {
    pub routes: Vec<Route>,
    pub unresolved: Vec<Unresolved>,
    pub scopes: Vec<Rc<Scope>>,
}

/// What stages share: the revision they read, each routes file and what it evaluates to, and the entities and metadata
/// they draw.
pub struct Routing<'c> {
    /// The extractor's context: the revision's files.
    pub cx: &'c Context,
    /// Each application's routes file, by [`crate::STAGE_FILES`].
    pub files: Vec<RoutesFile>,
    /// What each of `files` evaluates to, in the same order, by [`crate::STAGE_EVALUATE`].
    pub evaluated: Vec<Evaluated>,
    /// The extraction's entities, by [`crate::STAGE_ENTITIES`].
    pub entities: Vec<Value>,
    /// More metadata of the extraction, beside its framework, applications, unresolved count and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Routing<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Routing {
            cx,
            files: vec![],
            evaluated: vec![],
            entities: vec![],
            metadata: Map::new(),
        }
    }

    /// The revision's file `path`, `None` when it doesn't have it; one that can't be read fails as a routes file
    /// another draws does.
    pub fn read(&self, path: &str) -> Result<Option<String>> {
        self.read_or_fail(path, "A routes file can't be read: save it as UTF-8, at most 32 MiB")
    }

    /// The revision's file `path`, `None` when it doesn't have it, failing with `summary` when it can't be read.
    fn read_or_fail(&self, path: &str, summary: &str) -> Result<Option<String>> {
        if self.cx.files()?.iter().any(|f| f == path) {
            let source = self
                .cx
                .read_source(path)
                .map_err(|error| crate::failure::failing(summary, Some(path), error))?;
            Ok(Some(source))
        } else {
            Ok(None)
        }
    }

    /// The routes files to read: those `routes` selects that the revision has, or every application's.
    fn routes_files(&self, routes: Option<&[String]>) -> Result<Vec<String>> {
        let cx = self.cx;
        let selected = match routes {
            Some(routes) => routes.to_vec(),
            None => {
                let found: Vec<String> = cx
                    .files()?
                    .iter()
                    .filter(|f| !ignored(f) && application_root(f).is_some())
                    .cloned()
                    .collect();
                // A revision without any (before the application was added) has no routes.
                cx.subject_matches(DISCOVERED, &found)?;
                return Ok(found);
            }
        };
        let mut present = Vec::new();
        for path in selected {
            // A revision before the routes file existed has no routes.
            if cx.subject_exists(&path)? {
                present.push(path);
            } else {
                // A declared one the revision lacks is a missing input even when another is there.
                cx.missing_input(&path);
            }
        }
        Ok(present)
    }

    /// The inflections of the application at `root`: those its initializer (`initializer`, default
    /// `config/initializers/inflections.rb`) declares, with a diagnostic for each rule it doesn't read.
    fn inflections(&self, root: &str, initializer: Option<&str>) -> Result<Inflections> {
        let mut inflections = Inflections::default();
        let initializer = match initializer {
            Some(path) => path.to_owned(),
            None => format!("{root}config/initializers/inflections.rb"),
        };
        let summary =
            "The inflections initializer can't be read: save it as UTF-8, at most 32 MiB, or name another with inputs.inflections";
        if let Some(source) = self.read_or_fail(&initializer, summary)? {
            let statements = parse(&source, &initializer).map_err(|error| {
                crate::failure::unparsed(
                    "The inflections initializer doesn't parse as Ruby: fix it, or report it if Ruby runs it",
                    &initializer,
                    error,
                )
            })?;
            inflections.read(&statements);
            for rule in &inflections.unread {
                self.cx.diagnose(&format!("{initializer}: inflection rule not read: {rule}"));
            }
        }
        Ok(inflections)
    }

    /// The files stage: each application's routes file (those `routes` selects that the revision has, or every
    /// application's), its inflections (from `inflections`, or the initializer beside it) and whether it is API-only
    /// ([`Options::routes`], [`Options::inflections`], checked as their inputs are before anything is read).
    pub fn read_files(&mut self, routes: Option<&[String]>, inflections: Option<&str>) -> Result<()> {
        if let Some(routes) = routes {
            options::check_routes(routes)?;
        }
        options::check_inflections(inflections)?;
        for path in self.routes_files(routes)? {
            let root = application_root(&path).unwrap_or_default().to_owned();
            let inflections = self.inflections(&root, inflections)?;
            let summary = "An application's config/application.rb can't be read: save it as UTF-8, at most 32 MiB";
            let api_only = self
                .read_or_fail(&format!("{root}config/application.rb"), summary)?
                .is_some_and(|source| api_only(&source));
            let source = self.cx.read_source(&path).map_err(|error| {
                crate::failure::failing(
                    "A routes file can't be read: save it as UTF-8, at most 32 MiB, or name the routes files to read with inputs.routes",
                    Some(&path),
                    error,
                )
            })?;
            self.files.push(RoutesFile {
                root,
                path,
                source,
                api_only,
                inflections,
            });
        }
        Ok(())
    }

    /// The evaluate stage: each routes file evaluated with the routing `dsl` (Rails' own, [`Dsl::rails`], or a team's),
    /// reading the files it draws from the revision.
    pub fn evaluate(&mut self, dsl: &Dsl) -> Result<()> {
        let read = |path: &str| self.read(path);
        let mut evaluated = Vec::new();
        for file in &self.files {
            let application = Application {
                root: &file.root,
                path: &file.path,
                source: &file.source,
                api_only: file.api_only,
                inflections: &file.inflections,
                read: &read,
            };
            let (routes, unresolved, scopes) = evaluate_scoped(&application, dsl)?;
            evaluated.push(Evaluated {
                routes,
                unresolved,
                scopes,
            });
        }
        self.evaluated = evaluated;
        Ok(())
    }

    /// The entities stage: each application's constrained scopes, routes and unresolved declarations.
    pub fn draw(&mut self) -> Result<()> {
        for (file, evaluated) in self.files.iter().zip(&self.evaluated) {
            let app = file.root.trim_end_matches('/');
            self.entities
                .extend(build::entities(app, &evaluated.routes, &evaluated.unresolved, &evaluated.scopes));
        }
        Ok(())
    }

    /// The extraction: the entities, and metadata naming the framework, each application, how many declarations
    /// weren't expanded (with a diagnostic when any weren't) and the limitations.
    fn extraction(self) -> Value {
        let unresolved: usize = self.evaluated.iter().map(|evaluated| evaluated.unresolved.len()).sum();
        if unresolved > 0 {
            self.cx.diagnose(&format!(
                "{unresolved} routing declarations weren't expanded; they are listed as unresolved entities"
            ));
        }
        let applications: Vec<Value> = self
            .files
            .iter()
            .map(|file| json!({"routes": file.path, "apiOnly": file.api_only}))
            .collect();
        let mut metadata = self.metadata;
        metadata.insert("framework".into(), json!("rails"));
        metadata.insert(
            "authority".into(),
            json!("Rails config/routes.rb, evaluated statically by Projections"),
        );
        metadata.insert("applications".into(), json!(applications));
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
/// [`Options`] first: the built-in's, for [`crate::defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options::options(cx.definition())?);
    pipeline.check()?;
    let mut routing = Routing::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut routing)?;
    }
    Ok(routing.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`; an extension's is
/// `run(|options| defaults(options)…)` with stages of its own.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests {
    use super::{api_only, application_root};

    #[test]
    fn finds_applications_and_api_mode() {
        assert_eq!(application_root("config/routes.rb"), Some(""));
        assert_eq!(application_root("web/config/routes.rb"), Some("web/"));
        assert_eq!(application_root("webconfig/routes.rb"), None);
        assert!(api_only(
            "module App\n  class Application\n    config.api_only = true # JSON only\n"
        ));
        assert!(!api_only("    # config.api_only = true\n    config.api_only = false\n"));
    }
}
