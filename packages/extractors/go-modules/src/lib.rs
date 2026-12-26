//! The core of the `go-dependencies` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: the modules a Go module requires, read from its `go.mod` with no Go toolchain, no module downloads and no
//! network, as `graph/v0`.
//!
//! The built-in is [`defaults`], a composition of named stages over [`Modules`], each made by its factory:
//! [`manifest`] ([`STAGE_MANIFEST`]) reads and parses the `go.mod` ([`parse`]) of the module [`Options::module`] names,
//! [`requirements`] ([`STAGE_REQUIREMENTS`]) lists each module it requires once with the replacement that applies to it
//! ([`Requirement`]), and [`graph`] ([`STAGE_GRAPH`]) draws the module and what it requires. The definition's inputs are
//! read once, into [`Options`], and a stage gets its part when it's made. A team's conventions are stages of
//! its own: one after [`STAGE_REQUIREMENTS`] can leave requirements out or add to what each one's package shows
//! ([`Requirement::data`]). [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_go_modules::{STAGE_REQUIREMENTS, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // The team's own modules are marked, so a comparison tells them from third-party ones.
//!     let ours = Stage::new("ours", |modules| {
//!         for requirement in &mut modules.requirements {
//!             if requirement.require.path.starts_with("github.com/acme/") {
//!                 requirement.data.insert("internal".into(), true.into());
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_go_modules::run(|options| defaults(options).after(STAGE_REQUIREMENTS, [ours]))
//! }
//! ```

mod failure;
mod gomod;
mod options;
mod pipeline;

pub use gomod::{GoMod, Replace, Require, parse};
pub use options::{Options, options};
pub use pipeline::{
    ModulesFamily, Pipeline, STAGE_GRAPH, STAGE_MANIFEST, STAGE_REQUIREMENTS, Stage, defaults, graph, manifest, requirements,
};

use anyhow::Result;
use projections_extractor_sdk::{Context, Diagnostic, extraction, fail, key};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::process::ExitCode;

/// The built-in's extractor ID.
pub const EXTRACTOR: &str = "go-dependencies";

/// The ID of the module's own entity.
pub const ROOT: &str = "project-root";

/// One module the `go.mod` requires, once: its requirement (of a module listed twice, indirect only when both are),
/// the replacement that applies to it, and more data for its package entity.
#[derive(Debug, Clone)]
pub struct Requirement {
    pub require: Require,
    /// The replacement for its version, else one for every version ([`replacement`]).
    pub replace: Option<Replace>,
    /// More data its package entity shows, beside its `version` and `replace`; a stage of a team's own adds to it.
    pub data: Map<String, Value>,
}

/// What stages share: the revision they read, the `go.mod` and the modules it requires, and the entities,
/// relationships and metadata they draw.
pub struct Modules<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// [`Options::module`], the module's directory relative to the project (`""` for its root), by [`STAGE_MANIFEST`].
    pub directory: String,
    /// The `go.mod`'s path, by [`STAGE_MANIFEST`].
    pub manifest: String,
    /// Whether the revision has no `go.mod` there (before the module was added), by [`STAGE_MANIFEST`]: its
    /// extraction is empty.
    pub absent: bool,
    /// The `go.mod`, by [`STAGE_MANIFEST`].
    pub gomod: GoMod,
    /// Each module it requires, in path order, by [`STAGE_REQUIREMENTS`].
    pub requirements: Vec<Requirement>,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// More metadata of the extraction, beside its manifest, module and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Modules<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Modules {
            cx,
            directory: String::new(),
            manifest: String::new(),
            absent: false,
            gomod: GoMod::default(),
            requirements: vec![],
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
        }
    }

    /// [`STAGE_MANIFEST`]: reads the `go.mod` of the module in `directory` ([`Options::module`]). A revision without it
    /// (before it was added) is absent.
    pub fn read_manifest(&mut self, directory: &str) -> Result<()> {
        let cx = self.cx;
        self.directory = options::module_directory(directory)?;
        self.manifest = if self.directory.is_empty() {
            "go.mod".to_owned()
        } else {
            format!("{}/go.mod", self.directory)
        };
        // The subject is the module: a revision without its go.mod (before it was added) has no requirements.
        if !cx.subject_exists(&self.manifest)? {
            self.absent = true;
            return Ok(());
        }
        let source = cx.read_source(&self.manifest).map_err(|error| {
            failure::failing(
                "go.mod can't be read as text: fix the problem the first error names",
                Some(&self.manifest),
                error,
            )
        })?;
        self.gomod = parse(&source).map_err(|error| {
            const SUMMARY: &str = "go.mod doesn't parse as the go command reads it: fix the directive the first error names";
            match error.downcast_ref::<gomod::Malformed>() {
                Some(malformed) => fail(
                    SUMMARY,
                    Some(Diagnostic::new(&malformed.message).at(&self.manifest, u64::try_from(malformed.line).ok())),
                ),
                None => failure::failing(SUMMARY, Some(&self.manifest), error),
            }
        })?;
        Ok(())
    }

    /// [`STAGE_REQUIREMENTS`]: each module the `go.mod` requires, once, in path order, with its replacement. go.mod
    /// lists each once; of a module listed twice the go command keeps one, indirect only when both are.
    pub fn list_requirements(&mut self) -> Result<()> {
        let mut requires: BTreeMap<&str, Require> = BTreeMap::new();
        for require in &self.gomod.requires {
            requires
                .entry(&require.path)
                .and_modify(|kept| kept.indirect &= require.indirect)
                .or_insert_with(|| require.clone());
        }
        self.requirements = requires
            .into_values()
            .map(|require| Requirement {
                replace: replacement(&self.gomod.replaces, &require).cloned(),
                require,
                data: Map::new(),
            })
            .collect();
        Ok(())
    }

    /// [`STAGE_GRAPH`]: the module's entity (its directory, `go` and `toolchain` versions, tools and exclusions), a
    /// package for each module it requires, and the requirement, with the version it requires, from the module to it.
    pub fn draw(&mut self) -> Result<()> {
        if self.absent {
            return Ok(());
        }
        let (gomod, path) = (&self.gomod, self.manifest.as_str());
        let directory = if self.directory.is_empty() { "." } else { &self.directory };
        let evidence = |line: usize| json!([{"kind": "manifest", "source": path, "location": {"line": line}}]);
        let mut root = json!({"path": directory});
        for (field, value) in [("go", &gomod.go), ("toolchain", &gomod.toolchain)] {
            if let Some(value) = value {
                root[field] = json!(value);
            }
        }
        if !gomod.tools.is_empty() {
            let mut tools = gomod.tools.clone();
            tools.sort();
            root["tools"] = json!(tools);
        }
        if !gomod.excludes.is_empty() {
            let mut excludes = gomod.excludes.clone();
            excludes.sort();
            root["exclude"] = json!(excludes);
        }
        self.entities.push(json!({
            "id": ROOT, "kind": "project", "label": gomod.module.as_deref().unwrap_or(directory), "data": root,
            "confidence": "authoritative", "evidence": [{"kind": "manifest", "source": path}]
        }));
        for requirement in &self.requirements {
            let (module, require) = (&requirement.require.path, &requirement.require);
            // The module path is the identity: it carries the major version from v2 on (`/v2`), so a new major version
            // is another module, as it is to Go, and an update within one is one modified package.
            let id = key(&["package", module]);
            let mut data = json!({"version": require.version});
            if let Some(replace) = &requirement.replace {
                data["replace"] = json!(match &replace.new_version {
                    Some(version) => format!("{} {version}", replace.new),
                    None => replace.new.clone(),
                });
            }
            for (field, value) in &requirement.data {
                data[field] = value.clone();
            }
            self.entities.push(json!({"id": id, "kind": "package", "label": module, "data": data, "confidence": "authoritative", "evidence": evidence(require.line)}));
            let mut relationship = json!({"id": key(&["depends-on", ROOT, &id]), "kind": "depends-on", "from": ROOT, "to": id, "confidence": "authoritative", "evidence": evidence(require.line)});
            // The requirement carries the version it requires, as an npm dependency carries its range: a version bump
            // changes the requirement too, so the comparison says the module's requirements changed, indirect ones
            // included.
            relationship["data"] = if require.indirect {
                json!({"version": require.version, "indirect": true})
            } else {
                json!({"version": require.version})
            };
            self.relationships.push(relationship);
        }
        self.entities.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        self.relationships.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        Ok(())
    }

    /// The extraction: empty for a revision without the `go.mod`, else the graph, and metadata naming the manifest, the
    /// module and the limitations.
    fn extraction(self) -> Value {
        if self.absent {
            return extraction("graph/v0", vec![], vec![], None);
        }
        let mut limitations = vec![
            "go.mod records which modules the main module requires, not which module requires which: requirements marked `// indirect` are drawn from the module and marked indirect.",
            "Versions are the ones go.mod requires, which the go command selects; go.sum, go.work and vendor/modules.txt aren't read.",
        ];
        if self.gomod.go.as_deref().is_none_or(older_than_1_17) {
            limitations
                .push("This go.mod predates Go 1.17, so it may leave out indirect requirements that the modules it requires bring in.");
        }
        let mut metadata = self.metadata;
        metadata.insert("manifest".into(), json!(self.manifest));
        metadata.insert("module".into(), json!(self.gomod.module));
        metadata.insert("limitations".into(), json!(limitations));
        extraction("graph/v0", self.entities, self.relationships, Some(Value::Object(metadata)))
    }
}

/// The replacement that applies to `require`: one for its version, else one for every version; of several, the last.
pub fn replacement<'a>(replaces: &'a [Replace], require: &Require) -> Option<&'a Replace> {
    let matching = |versioned: bool| {
        replaces
            .iter()
            .rev()
            .find(|r| r.old == require.path && r.old_version.as_deref().map(|v| v == require.version) == versioned.then_some(true))
    };
    matching(true).or_else(|| matching(false))
}

/// Whether a `go` directive's version (`1.16`, `1.21.0`) is older than 1.17, from which go.mod lists every module the
/// build needs.
fn older_than_1_17(go: &str) -> bool {
    let mut parts = go.split('.').map(|part| part.parse::<u64>().unwrap_or(0));
    let (major, minor) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    (major, minor) < (1, 17)
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into
/// [`Options`] first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut modules = Modules::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut modules)?;
    }
    Ok(modules.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_versioned_replacement_wins_over_one_for_every_version() {
        let gomod = parse(
            "module m\nrequire (\n\texample.com/a v1.2.0\n\texample.com/b v1.0.0\n)\nreplace example.com/a => ../a\nreplace example.com/a v1.2.0 => example.com/fork v1.2.1\nreplace example.com/b v0.9.0 => ../b\n",
        )
        .unwrap();
        let a = replacement(&gomod.replaces, &gomod.requires[0]).unwrap();
        assert_eq!(a.new, "example.com/fork");
        // A replacement for another version doesn't apply.
        assert!(replacement(&gomod.replaces, &gomod.requires[1]).is_none());
        assert!(older_than_1_17("1.16"));
        assert!(!older_than_1_17("1.21.0"));
    }
}
