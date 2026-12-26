//! The library `github-actions-jobs` is built from: the job graph a GitHub Actions workflow declares (what starts it,
//! its jobs and their `needs`, and what each job runs on, how long it may take, the actions it uses and the runs its
//! matrix expands to).
//!
//! Each step is a named [`Stage`] over a [`Workflow`], made by its factory: [`workflow`] ([`STAGE_WORKFLOW`]), given
//! [`Options::workflow_path`], [`jobs`] ([`STAGE_JOBS`]) and [`graph`] ([`STAGE_GRAPH`]). [`defaults`] composes the
//! built-in from them, and a team puts its own stages before or after them ([`Pipeline`]). The definition's inputs are
//! read once, into [`Options`]. Reading a workflow runs nothing.

pub mod constants;
pub mod expression;
mod failure;
pub mod job;
pub mod matrix;
mod options;
mod pipeline;

pub use options::{Options, options};
pub use pipeline::{Pipeline, STAGE_GRAPH, STAGE_JOBS, STAGE_WORKFLOW, Stage, Workflows, defaults, graph, jobs, workflow};

use anyhow::Result;
use constants::*;
use projections_extractor_sdk::{
    Context, Diagnostic, LabelFormat, extraction, fail, key, label_format, object, parse_yaml, relationship, strings,
};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::process::ExitCode;

/// The extractor the built-in is, which names its failures.
pub const EXTRACTOR: &str = "github-actions-jobs";

/// One job of the workflow, as [`STAGE_JOBS`] reads it.
#[derive(Clone, Debug, PartialEq)]
pub struct Job {
    /// Its key under `jobs`, which its entity's ID is made from (`job:<id>`).
    pub id: String,
    /// What the workflow declares for it, as written.
    pub declaration: Map<String, Value>,
    /// The jobs it `needs`, as declared, each one the workflow declares.
    pub needs: Vec<String>,
    /// Its label: its `name`, or its key when only a run can spell the name (`Build on ${{ matrix.os }}`).
    pub label: String,
    /// Its label's declared format: text for a `name` its author wrote, none for its key, which is code as undeclared.
    pub label_format: Option<LabelFormat>,
    /// Its entity's data: what it declares about how it runs ([`job::details`]). Empty data is left out.
    pub data: Map<String, Value>,
}

impl Job {
    /// The reusable workflow it calls (`uses: org/repo/.github/workflows/deploy.yml@v2`), if it calls one.
    pub fn uses(&self) -> Option<&str> {
        self.declaration.get("uses").and_then(Value::as_str)
    }

    /// The input `name` it passes the reusable workflow it calls (`with: {environment: production}`).
    pub fn with(&self, name: &str) -> Option<&Value> {
        self.declaration.get("with").and_then(|with| with.get(name))
    }
}

/// What the stages read and build: the workflow, what starts it and its jobs, then the graph.
pub struct Workflow<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The workflow file, relative to the repository ([`Options::workflow_path`]), by [`STAGE_WORKFLOW`].
    pub path: String,
    /// Whether the revision lacks the workflow (before it was added): later stages do nothing, and the extraction is
    /// absent.
    pub absent: bool,
    /// The workflow as parsed, by [`STAGE_WORKFLOW`].
    pub document: Value,
    /// What starts it: each event its `on` names, `{event, filters}` ([`job::events`]), by [`STAGE_WORKFLOW`].
    pub events: Vec<Value>,
    /// Its jobs, by key, by [`STAGE_JOBS`].
    pub jobs: Vec<Job>,
    /// The extraction's entities and relationships, by [`STAGE_GRAPH`].
    pub entities: Vec<Value>,
    pub relationships: Vec<Value>,
    /// The extraction's metadata: its source, the workflow and its limitations, by [`STAGE_WORKFLOW`].
    pub metadata: Map<String, Value>,
}

impl<'c> Workflow<'c> {
    /// Nothing read yet, for `cx`.
    pub fn new(cx: &'c Context) -> Self {
        Workflow {
            cx,
            path: String::new(),
            absent: false,
            document: Value::Null,
            events: Vec::new(),
            jobs: Vec::new(),
            entities: Vec::new(),
            relationships: Vec::new(),
            metadata: Map::new(),
        }
    }

    /// [`STAGE_WORKFLOW`]: parses the workflow at `path` ([`Options::workflow_path`]) and reads its events. Malformed
    /// YAML and duplicate keys fail.
    pub fn read(&mut self, path: &str) -> Result<()> {
        let cx = self.cx;
        self.path = options::workflow_path(path)?.to_owned();
        self.metadata.insert("source".to_owned(), json!(SOURCE));
        self.metadata.insert("workflow".to_owned(), json!(self.path));
        self.metadata.insert("limitations".to_owned(), json!([LIMITATION]));
        // A revision without the workflow (before it was added) has no jobs.
        if !cx.subject_exists(&self.path)? {
            self.absent = true;
            return Ok(());
        }
        let yaml = cx.read_source(&self.path).map_err(|error| {
            failure::failing(
                "The workflow file can't be read: check that it's a text file",
                Some(&self.path),
                error,
            )
        })?;
        self.document = parse_yaml(&yaml, &self.path)
            .map_err(|error| failure::failing("The workflow isn't valid YAML: fix it", Some(&self.path), error))?;
        self.events = job::events(self.document.get("on").unwrap_or(&Value::Null));
        Ok(())
    }

    /// [`STAGE_JOBS`]: reads each job. A job that isn't a mapping, `needs` naming an expression or a job the workflow
    /// doesn't declare, and `needs` that form a cycle fail, as a declared graph can't hold them.
    pub fn read_jobs(&mut self) -> Result<()> {
        if self.absent {
            return Ok(());
        }
        // A workflow Actions can't run, failing at the workflow file.
        let invalid = |summary: &str, message: String| fail(summary, Some(Diagnostic::new(message).at(&self.path, None)));
        let jobs = object(&self.document["jobs"], "workflow.jobs").map_err(|error| {
            invalid(
                "The workflow's jobs aren't a mapping of job IDs to jobs: fix the workflow",
                format!("{error:#}"),
            )
        })?;
        if jobs.is_empty() {
            return Err(invalid(
                "The workflow declares no jobs: add one, or set inputs.workflowPath to another workflow",
                "workflow.jobs is empty".to_owned(),
            ));
        }
        let mut needs = BTreeMap::new();
        for (id, job) in jobs {
            object(job, &format!("jobs.{id}")).map_err(|error| invalid("A job isn't a mapping: fix the workflow", format!("{error:#}")))?;
            let declared = match job.get("needs") {
                None => vec![],
                Some(Value::String(s)) => vec![s.clone()],
                Some(v) => strings(v, &format!("jobs.{id}.needs")).map_err(|error| {
                    invalid(
                        "A job's needs isn't a job ID or a list of them: fix the workflow",
                        format!("{error:#}"),
                    )
                })?,
            };
            for dependency in &declared {
                if dependency.contains("${{") {
                    return Err(invalid(
                        "A job's needs uses an expression, which a declared job graph can't show: name the jobs instead",
                        format!("jobs.{id}.needs uses an expression, which a declared job graph cannot represent"),
                    ));
                }
                if !jobs.contains_key(dependency) {
                    return Err(invalid(
                        "A job needs a job the workflow doesn't declare: fix its needs",
                        format!("jobs.{id}.needs names {dependency}, which the workflow does not declare"),
                    ));
                }
            }
            needs.insert(id.as_str(), declared);
        }
        if let Some(cycle) = cycle(&needs) {
            return Err(invalid(
                "The workflow's jobs need each other in a cycle: fix their needs",
                format!("Workflow jobs form a needs cycle: {}", cycle.join(" → ")),
            ));
        }
        let mut read = Vec::new();
        for (id, job) in jobs {
            let declaration = job.as_object().unwrap().clone();
            // A name that only a run can spell (`Build on ${{ matrix.os }}`) leaves the job's key as its label, as Actions does.
            let name = declaration
                .get("name")
                .and_then(Value::as_str)
                .filter(|name| !expression::has_expression(name));
            read.push(Job {
                id: id.clone(),
                needs: needs[id.as_str()].clone(),
                label: name.map_or_else(|| id.clone(), str::to_owned),
                label_format: name.map(|_| LabelFormat::Text),
                data: job::details(&declaration),
                declaration,
            });
        }
        self.jobs = read;
        Ok(())
    }

    /// [`STAGE_GRAPH`]: draws a `trigger` entity for the workflow's events, which `triggers` every job that needs none,
    /// one `job` entity per job, and a `precedes` relationship from each job to every job that needs it.
    pub fn draw(&mut self) -> Result<()> {
        if self.absent {
            return Ok(());
        }
        let evidence = json!([{"kind": EVIDENCE_KIND, "source": self.path}]);
        let trigger = key(&[TRIGGER, TRIGGER_KEY]);
        if !self.events.is_empty() {
            let label = self
                .events
                .iter()
                .map(|event| event["event"].as_str().unwrap())
                .collect::<Vec<_>>()
                .join(", ");
            let mut data = json!({"events": self.events});
            if let Some(name) = self.document.get("name").and_then(Value::as_str) {
                data["workflow"] = json!(name);
            }
            self.entities.push(
                json!({"id": trigger, "kind": TRIGGER, "label": label, "confidence": "authoritative", "evidence": evidence, "data": data}),
            );
        }
        for job in &self.jobs {
            let id = key(&[JOB, &job.id]);
            let mut entity = json!({"id": id, "kind": JOB, "label": job.label, "confidence": "authoritative", "evidence": evidence});
            if let Some(format) = job.label_format {
                entity = label_format(entity, format);
            }
            if !job.data.is_empty() {
                entity["data"] = Value::Object(job.data.clone());
            }
            self.entities.push(entity);
            if job.needs.is_empty() && !self.events.is_empty() {
                let mut edge = relationship(TRIGGERS, &trigger, &id);
                edge["evidence"] = evidence.clone();
                self.relationships.push(edge);
            }
            for dependency in &job.needs {
                let mut edge = relationship(PRECEDES, &key(&[JOB, dependency]), &id);
                edge["evidence"] = evidence.clone();
                self.relationships.push(edge);
            }
        }
        let mut seen = BTreeSet::new();
        self.relationships
            .retain(|edge| seen.insert(edge["id"].as_str().unwrap().to_owned()));
        Ok(())
    }

    /// The extraction: the entities and relationships drawn, with the metadata.
    pub fn extraction(self) -> Value {
        extraction(SCHEMA, self.entities, self.relationships, Some(Value::Object(self.metadata)))
    }
}

/// The extraction `compose(options)` builds from the revision `cx` examines, the definition's inputs read into
/// [`Options`] first.
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut workflow = Workflow::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut workflow)?;
    }
    Ok(workflow.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

/// One cycle among the jobs' `needs`, as job IDs from its first job back to it.
fn cycle(needs: &BTreeMap<&str, Vec<String>>) -> Option<Vec<String>> {
    #[derive(Clone, Copy, PartialEq)]
    enum State {
        Visiting,
        Done,
    }
    fn visit<'a>(
        job: &'a str,
        needs: &'a BTreeMap<&str, Vec<String>>,
        states: &mut BTreeMap<&'a str, State>,
        path: &mut Vec<&'a str>,
    ) -> Option<Vec<String>> {
        match states.get(job) {
            Some(State::Done) => return None,
            Some(State::Visiting) => {
                let start = path.iter().position(|j| *j == job).unwrap();
                let mut cycle: Vec<String> = path[start..].iter().map(|j| (*j).to_owned()).collect();
                cycle.push(job.to_owned());
                return Some(cycle);
            }
            None => {}
        }
        states.insert(job, State::Visiting);
        path.push(job);
        for dependency in &needs[job] {
            if let Some(cycle) = visit(dependency, needs, states, path) {
                return Some(cycle);
            }
        }
        path.pop();
        states.insert(job, State::Done);
        None
    }
    let mut states = BTreeMap::new();
    needs.keys().find_map(|job| visit(job, needs, &mut states, &mut vec![]))
}
