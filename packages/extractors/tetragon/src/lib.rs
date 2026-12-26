//! The core of the `tetragon-policies` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: which kernel and user-space hooks Tetragon `TracingPolicy` and `TracingPolicyNamespaced` resources observe
//! or enforce, under which conditions and for which workloads. The checked-in YAML is the policy, so reading it runs
//! nothing and needs no trust. The vocabulary is shared by every runtime policy extractor; see
//! `docs/models/runtime-policy-model.md`.
//!
//! The model is Tetragon's own: [`add`] reads one policy resource into a [`Model`] (the policy, its probes, hooks,
//! selectors and effects, and the [`Workloads`] it applies to, after Tetragon's filtering truth table), [`Crds`] checks
//! policies against the repository's CRDs, [`agent`], [`kernels`] and [`workloads`] add the deployment facts that
//! change what a policy means in practice, and [`selector`] and [`matches`] read and test Kubernetes label selectors.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory from its
//! part of the [`Options`]: [`sources_stage`] ([`STAGE_SOURCES`]) finds the manifests, [`crds`] ([`STAGE_CRDS`]) reads
//! the CRDs, [`policies`] ([`STAGE_POLICIES`]) reads the policies, and [`agent_stage`] ([`STAGE_AGENT`]),
//! [`kernels_stage`] ([`STAGE_KERNELS`]) and [`workloads_stage`] ([`STAGE_WORKLOADS`]) add the deployment facts. A
//! team's conventions are its own: its workload resources are [`WorkloadKind`]s the workloads stage it makes in place
//! of the built-in's reads ([`STAGE_WORKLOADS`]); a stage after [`STAGE_POLICIES`] can read what its policies'
//! annotations say from [`Model::resources`]. [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_tetragon::{STAGE_POLICIES, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // A policy's `security.example.com/owner` annotation names the team that owns it.
//!     let owners = Stage::new("owners", |database| {
//!         let model = &mut database.model;
//!         for entity in model.entities.iter_mut().filter(|entity| entity["kind"] == "policy") {
//!             let id = entity["id"].as_str().unwrap_or_default();
//!             let annotations = &model.resources[id]["metadata"]["annotations"];
//!             if let Some(owner) = annotations["security.example.com/owner"].as_str() {
//!                 entity["data"]["owner"] = owner.into();
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_tetragon::run(|options| defaults(options).after(STAGE_POLICIES, [owners]))
//! }
//! ```

mod crd;
mod documents;
mod enrich;
mod failure;
mod hooks;
mod options;
mod pipeline;
mod policy;
mod scope;
mod sources;
mod terms;

pub use crd::Crds;
pub use documents::read;
pub use enrich::{WorkloadKind, agent, kernels, workload_kinds, workloads};
pub use hooks::{function_category, function_stability, syscall, tracepoint_category};
pub use options::{Helm, Kustomize, Options, Sources, options};
pub use pipeline::{
    Databases, Pipeline, STAGE_AGENT, STAGE_CRDS, STAGE_KERNELS, STAGE_POLICIES, STAGE_SOURCES, STAGE_WORKLOADS, Stage, agent_stage, crds,
    defaults, kernels_stage, policies, sources_stage, workloads_stage,
};
pub use policy::{Document, ENGINE, Model, Site, add};
pub use scope::{Requirement, Selector, Workloads, matches, selector, selector_json, selector_terms};
pub use sources::{DEFAULT_PATHS, Source, matching, sources};
pub use terms::{Terms, escape};

use anyhow::Result;
use projections_extractor_sdk::{Context, extraction};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "tetragon-policies";

/// The schema every extraction has.
pub const SCHEMA: &str = "architecture/v0";

/// The vocabulary every extraction declares, defined in `docs/models/runtime-policy-model.md`.
pub const VOCABULARY: &str = "runtime-policy/v0";

/// The policy kinds the CRDs are read for.
pub const POLICY_KINDS: [&str; 2] = ["TracingPolicy", "TracingPolicyNamespaced"];

/// What stages share: the revision they read and its namespace, the manifests, the CRDs, the workload kinds, and the
/// model of the policies and the facts the stages add to it.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// `inputs.namespace`: the namespace of namespaced policies and workloads that name none.
    pub namespace: Option<String>,
    /// The manifests to read, by [`STAGE_SOURCES`].
    pub sources: Vec<Source>,
    /// Whether the policy set is present at the revision: whether any of what selects it exists, by [`STAGE_SOURCES`].
    /// An absent policy set gains no deployment facts.
    pub present: bool,
    /// The repository's policy CRDs, by [`STAGE_CRDS`] when `inputs.crdPath` names some that exist.
    pub crds: Option<Crds>,
    /// The policies and the facts about where they run, by [`STAGE_POLICIES`], [`STAGE_AGENT`], [`STAGE_KERNELS`] and
    /// [`STAGE_WORKLOADS`].
    pub model: Model,
    /// The labels of the sources that had policies, by [`STAGE_POLICIES`]: the extraction's `metadata.sources`.
    pub read: Vec<String>,
    /// More metadata of the extraction, beside its engine, policies, sources and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            namespace: None,
            sources: vec![],
            present: false,
            crds: None,
            model: Model::default(),
            read: vec![],
            metadata: Map::new(),
        }
    }

    /// The sources stage: the manifests `selection` selects ([`Options::sources`], checked as its inputs are), and
    /// whether the policy set is present.
    pub fn find_sources(&mut self, selection: &Sources) -> Result<()> {
        let cx = self.cx;
        (self.sources, self.present) = sources(cx.root(), cx.files()?, selection, cx)?;
        Ok(())
    }

    /// The CRDs stage: the policy CRDs `paths` names ([`Options::crd_paths`], checked as `inputs.crdPath` is), when
    /// some exist.
    pub fn read_crds(&mut self, paths: Option<&[String]>) -> Result<()> {
        let Some(paths) = paths else { return Ok(()) };
        options::entries(paths, "inputs.crdPath")?;
        let mut present = vec![];
        for path in paths {
            if self.cx.input_exists(path)? {
                present.push(path.clone());
            }
        }
        if !present.is_empty() {
            self.crds = Some(Crds::read(self.cx.root(), &present, &POLICY_KINDS)?);
        }
        Ok(())
    }

    /// The policies stage: every policy in the sources, checked against the CRDs, a namespaced policy without a
    /// namespace in `namespace` ([`Options::namespace`], checked as `inputs.namespace` is).
    pub fn read_policies(&mut self, namespace: Option<&str>) -> Result<()> {
        if let Some(namespace) = namespace {
            options::nonempty(namespace, "inputs.namespace")?;
        }
        self.namespace = namespace.map(str::to_owned);
        let read = read(
            self.cx,
            &mut self.model,
            &self.sources,
            self.crds.as_ref(),
            self.namespace.as_deref(),
        )?;
        self.read.extend(read);
        if let Some(crds) = &self.crds {
            self.model.limitations.insert(format!(
                "Policies are checked against the CRDs in {} without their CEL rules (`x-kubernetes-validations`).",
                crds.paths
                    .iter()
                    .map(|path| format!("`{}`", escape(path)))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        Ok(())
    }

    /// The deployment file `path` names (checked as the input `name` is), when the policy set is present and the file
    /// exists.
    fn deployment_file<'p>(&self, path: Option<&'p str>, name: &str) -> Result<Option<&'p str>> {
        let Some(path) = path else {
            return Ok(None);
        };
        options::nonempty(path, &format!("inputs.{name}"))?;
        // An absent policy set gains nothing from what describes where it would run.
        Ok((self.cx.input_exists(path)? && self.present).then_some(path))
    }

    /// The agent stage: the Tetragon agent from the Helm values `path` names ([`Options::agent_values_path`]), and the
    /// policies its settings stop.
    pub fn add_agent(&mut self, path: Option<&str>) -> Result<()> {
        if let Some(path) = self.deployment_file(path, "agentValuesPath")? {
            agent(&mut self.model, self.cx.root(), path).map_err(|error| {
                failure::failing(
                    "The Tetragon agent's Helm values aren't as its chart reads them: fix the setting the first error names",
                    Some(path),
                    error,
                )
            })?;
        }
        Ok(())
    }

    /// The kernels stage: the kernel profiles `path` describes ([`Options::kernel_profiles_path`]), and what they can't
    /// load.
    pub fn add_kernels(&mut self, path: Option<&str>) -> Result<()> {
        if let Some(path) = self.deployment_file(path, "kernelProfilesPath")? {
            kernels(&mut self.model, self.cx.root(), path).map_err(|error| {
                failure::failing(
                    "The kernel profiles aren't as this extractor reads them: fix the profile the first error names",
                    Some(path),
                    error,
                )
            })?;
        }
        Ok(())
    }

    /// The workloads stage: the workloads of `kinds` in the files `patterns` selects ([`Options::workload_paths`],
    /// checked as `inputs.workloadPaths` is), a namespaced one without a namespace in `namespace`
    /// ([`Options::namespace`]), and which policies cover them.
    pub fn add_workloads(&mut self, patterns: Option<&[String]>, namespace: Option<&str>, kinds: &[WorkloadKind]) -> Result<()> {
        if let Some(namespace) = namespace {
            options::nonempty(namespace, "inputs.namespace")?;
        }
        let Some(patterns) = patterns else {
            return Ok(());
        };
        let files = self.cx.files()?;
        let patterns = matching(self.cx, files, patterns, "inputs.workloadPaths", false)?;
        if patterns != json!([]) && self.present {
            workloads(&mut self.model, self.cx.root(), files, &patterns, namespace, kinds)?;
        }
        Ok(())
    }

    /// The extraction: the model's entities, hooks and subjects, its relationships, and the metadata.
    fn extraction(self) -> Value {
        let model = self.model;
        let policies = model.identities.len();
        let mut entities = model.entities;
        entities.extend(model.hooks.into_values());
        entities.extend(model.subjects.into_values());
        let mut metadata = json!({
            "engine": ENGINE,
            "policies": policies,
            "sources": self.read,
            "limitations": model.limitations.into_iter().collect::<Vec<_>>(),
        });
        if let Some(metadata) = metadata.as_object_mut() {
            metadata.extend(self.metadata);
        }
        let mut extraction = extraction(SCHEMA, entities, model.relationships, Some(metadata));
        extraction["vocabularies"] = json!([VOCABULARY]);
        extraction
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut database = Database::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut database)?;
    }
    Ok(database.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}
