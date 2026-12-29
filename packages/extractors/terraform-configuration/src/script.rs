//! The `terraform-modules` built-in's Starlark scripts (**experimental**, decision 0100): the module a script loads,
//! `@projections/terraform`, and the context its stages get over the entities the graph stage draws. With the `scripts`
//! feature.
//!
//! The module exports `terraform`: the stage names (`terraform.GRAPH` is [`STAGE_GRAPH`], and so on), a factory for each
//! stage (`terraform.files(include = ["infra/**"])`, `terraform.configuration(secrets = ["*_dsn"])`) and
//! `terraform.defaults(options)`, the built-in's pipeline. A script's stage goes after the graph stage: its context
//! reads the modules and declarations drawn there as plain dicts and lists (copies), their values as written with the
//! values of names that hold a secret already replaced, and writes to them, so a script can't leave a relationship
//! pointing at a removed entity. Which names hold a secret is data a script gives the configuration stage, never code
//! that runs while the files are read.

use crate::pipeline::{Pipeline, STAGE_CONFIGURATION, STAGE_FILES, STAGE_GRAPH, Stage, files, graph_stage};
use crate::{Options, Secret, extract, options};
use anyhow::{Result, anyhow, bail};
use projections_extractor_sdk::{Context, Diagnostic, glob, relationship};
use projections_extractor_starlark::{
    Binding, Composed, Runtime, builtin_stage, compose, item_to_starlark, new_pipeline, to_data, to_json,
};
use serde_json::{Value as Json, json};
use starlark::any::ProvidesStaticType;
use starlark::environment::{GlobalsBuilder, Methods, MethodsBuilder};
use starlark::eval::Evaluator;
use starlark::values::dict::DictRef;
use starlark::values::list::{AllocList, UnpackList};
use starlark::values::none::{NoneOr, NoneType};
use starlark::values::{Heap, NoSerialize, StarlarkPagablePanic, StarlarkValue, Value, starlark_value};
use starlark::{starlark_module, starlark_simple_value};
use std::collections::BTreeSet;
use std::fmt::{self, Display};
use std::rc::Rc;

pub use projections_extractor_starlark::Script;

/// The module a script loads.
pub const SCRIPT_MODULE: &str = "@projections/terraform";

/// The major version of the script surface: the module's names, the context's methods and the stage names. It's `0`
/// while scripts are experimental, so any release may change it.
pub const SCRIPT_VERSION: u32 = 0;

/// What `terraform-modules` offers scripts.
pub const BINDING: Binding = Binding {
    extractor: crate::EXTRACTOR,
    module: SCRIPT_MODULE,
    symbol: "terraform",
    version: SCRIPT_VERSION,
    members: terraform_module,
};

/// The values of an entity the graph stage writes from what the files declare: a script setting one would misstate it.
const DRAWN: [&str; 9] = [
    "address",
    "module",
    "type",
    "provider",
    "source",
    "version",
    "localModule",
    "values",
    "directory",
];

/// The extraction `script` composes, of the `.tf` files the definition selects at the revision `cx` examines: as
/// [`extract`] gives it, with the pipeline the script's `pipeline(options, inputs)` returns, and the warnings its stages
/// reported.
pub fn collect_script(cx: &Context, script: &Script) -> Result<Json> {
    // A script is repository code: however the extractor is invoked, it runs only when the run is trusted.
    cx.require_trust()?;
    let definition = cx.definition();
    let options = options(definition)?;
    let inputs = crate::options::script_inputs(definition);
    let (stages, runtime) = compose(script, &BINDING, &options_json(&options), &inputs)?;
    // A stage before the graph stage has no entities to read or change: they're drawn there.
    let mut drawn = false;
    let mut made_stages = Vec::with_capacity(stages.len());
    for stage in stages {
        let is_graph = matches!(&stage, Composed::Builtin { name, .. } if name == STAGE_GRAPH);
        made_stages.push(made(stage, &runtime, drawn)?);
        drawn |= is_graph;
    }
    let pipeline = Pipeline::from(made_stages);
    let extraction = extract(cx, |_| pipeline);
    for warning in runtime.take_warnings() {
        cx.warn(warning);
    }
    extraction
}

/// The options a script's `pipeline` receives, as the built-in read them.
fn options_json(options: &Options) -> Json {
    json!({"include": options.include, "exclude": options.exclude})
}

/// The stage `composed` names: one of the built-in's own, made by its factory, or the script's, run over the context.
/// `drawn` says whether the graph stage runs before it.
fn made(composed: Composed, runtime: &Rc<Runtime>, drawn: bool) -> Result<Stage> {
    match composed {
        Composed::Builtin { name, options } => builtin(&name, &options),
        Composed::Script { name, run } => {
            let runtime = Rc::clone(runtime);
            let stage = name.clone();
            Ok(Stage::new(&name, move |database| {
                let mut host = Host {
                    entities: &mut database.entities,
                    relationships: &mut database.relationships,
                    runtime: &runtime,
                    stage: &stage,
                    drawn,
                };
                runtime.run_stage(&stage, &run, GraphContext, &mut host)
            }))
        }
    }
}

/// Whether a name holds a secret by the globs `given` lists (each a nonempty string), or `None` when it lists none.
fn secret_patterns(given: &Json) -> Result<Option<Rc<Secret>>> {
    let mut patterns = vec![];
    for pattern in given.as_array().into_iter().flatten() {
        let Some(pattern) = pattern.as_str().filter(|pattern| !pattern.is_empty()) else {
            bail!("A secret's name pattern is a nonempty string, such as \"*_dsn\"");
        };
        patterns.push(glob(pattern).map_err(|error| anyhow!("The secret name pattern {pattern:?} isn't a glob: {error:#}"))?);
    }
    if patterns.is_empty() {
        return Ok(None);
    }
    Ok(Some(Rc::new(move |name: &str| {
        patterns.iter().any(|pattern| pattern.is_match(name))
    })))
}

/// The built-in's own stage `name`, made by its factory from `given`, its part of the options.
fn builtin(name: &str, given: &Json) -> Result<Stage> {
    Ok(match name {
        STAGE_FILES => {
            let options = crate::options::stage_options(given)?;
            files(options.include, options.exclude)
        }
        STAGE_CONFIGURATION => {
            let extra = secret_patterns(&given["secrets"])?;
            Stage::new(STAGE_CONFIGURATION, move |database| {
                if let Some(extra) = &extra {
                    let (rule, extra) = (Rc::clone(&database.secret), Rc::clone(extra));
                    database.secret = Rc::new(move |name| rule(name) || extra(name));
                }
                database.read_configuration()
            })
        }
        STAGE_GRAPH => graph_stage(),
        _ => bail!("terraform-modules has no stage named {name}"),
    })
}

/// The members of `terraform`: the stage names, a factory for each stage, and `defaults`.
#[starlark_module]
fn terraform_module(builder: &mut GlobalsBuilder) {
    const FILES: &str = STAGE_FILES;
    const CONFIGURATION: &str = STAGE_CONFIGURATION;
    const GRAPH: &str = STAGE_GRAPH;
    /// The major version of the script surface this CLI offers.
    const VERSION: i32 = SCRIPT_VERSION as i32;

    /// The built-in's pipeline: its stages in order, the files stage given `options`' `include` and `exclude`.
    fn defaults<'v>(options: Value<'v>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        let options = to_json(options, "options")?;
        let given = json!({"include": options["include"], "exclude": options["exclude"]});
        crate::options::stage_options(&given)?;
        let stages = vec![
            builtin_stage(heap, STAGE_FILES, given),
            builtin_stage(heap, STAGE_CONFIGURATION, json!({})),
            builtin_stage(heap, STAGE_GRAPH, json!({})),
        ];
        Ok(new_pipeline(heap, stages))
    }

    /// The files stage: the `.tf` files the globs `include` selects (every one when it names none) but those `exclude`
    /// and `.terraform` directories hold.
    fn files<'v>(
        #[starlark(require = named, default = UnpackList::default())] include: UnpackList<String>,
        #[starlark(require = named, default = UnpackList::default())] exclude: UnpackList<String>,
        heap: Heap<'v>,
    ) -> anyhow::Result<Value<'v>> {
        let given = json!({"include": include.items, "exclude": exclude.items});
        crate::options::stage_options(&given).map_err(|error| anyhow!("{STAGE_FILES}'s arguments: {error:#}"))?;
        Ok(builtin_stage(heap, STAGE_FILES, given))
    }

    /// The configuration stage: the files' modules and declarations, the values written out in full under a name that
    /// holds a secret replaced: a name the built-in's rule says does (`password`, `client_secret`, …), or one a glob of
    /// `secrets` matches, as written (`*_dsn`).
    fn configuration<'v>(
        #[starlark(require = named, default = UnpackList::default())] secrets: UnpackList<String>,
        heap: Heap<'v>,
    ) -> anyhow::Result<Value<'v>> {
        let given = json!({"secrets": secrets.items});
        secret_patterns(&given["secrets"])?;
        Ok(builtin_stage(heap, STAGE_CONFIGURATION, given))
    }

    /// The graph stage: each module and declaration, and the references between them.
    fn graph<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_GRAPH, json!({})))
    }
}

/// What a script's stage reads and changes through its context: the entities and relationships the graph stage drew,
/// whether it has drawn them yet, and the run it's part of. The evaluator holds it while the stage runs, and the
/// context's methods reach it there.
#[derive(ProvidesStaticType)]
struct Host<'a> {
    entities: &'a mut Vec<Json>,
    relationships: &'a mut Vec<Json>,
    runtime: &'a Runtime,
    stage: &'a str,
    drawn: bool,
}

/// The context a script's stage function receives: its methods read and change the entities the stage runs over.
#[derive(Debug, ProvidesStaticType, NoSerialize, allocative::Allocative, StarlarkPagablePanic)]
struct GraphContext;

starlark_simple_value!(GraphContext);

impl Display for GraphContext {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "terraform.context")
    }
}

#[starlark_value(type = "terraform.context")]
impl<'v> StarlarkValue<'v> for GraphContext {
    fn get_methods() -> Option<&'static Methods> {
        starlark::methods_static!(METHODS = context_methods);
        Some(METHODS.methods())
    }
}

/// The run's host, which the evaluator holds while a stage runs, once the graph stage has drawn the entities.
fn host<'a, 'e>(eval: &'a mut Evaluator<'_, '_, 'e>) -> anyhow::Result<&'a mut Host<'e>> {
    let host = eval
        .extra_mut
        .as_deref_mut()
        .and_then(|extra| extra.downcast_mut::<Host<'e>>())
        .ok_or_else(|| anyhow!("The context is only usable while its stage runs"))?;
    if !host.drawn {
        bail!("The entities are drawn by {STAGE_GRAPH}: put this stage after it");
    }
    Ok(host)
}

/// The entity `id`, or a failure saying no entity is named so.
fn known<'e>(entities: &'e [Json], id: &str) -> anyhow::Result<&'e Json> {
    entities
        .iter()
        .find(|entity| entity["id"] == id)
        .ok_or_else(|| anyhow!("No module or declaration is named {id:?}"))
}

/// Whether an item, an entity or a relationship, already has the ID `id`: they share one namespace.
fn taken(host: &Host, id: &str) -> bool {
    host.entities.iter().any(|entity| entity["id"] == id) || host.relationships.iter().any(|r| r["id"] == id)
}

#[starlark_module]
fn context_methods(builder: &mut MethodsBuilder) {
    /// The modules and declarations drawn, in order, as dicts (copies): each an `architecture/v0` entity. With `kind`,
    /// only those of that kind (`module`, a module's directory or a module call; `resource`, `data-source`, `variable`,
    /// `output` or `local`); with `type`, only
    /// resources and data sources of that type (`aws_s3_bucket`).
    fn entities<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = named, default = NoneOr::None)] kind: NoneOr<&str>,
        #[starlark(require = named, default = NoneOr::None)] r#type: NoneOr<&str>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let (kind, wanted) = (kind.into_option(), r#type.into_option());
        let entities: Vec<Value<'v>> = host
            .entities
            .iter()
            .filter(|entity| kind.is_none_or(|kind| entity["kind"] == kind))
            .filter(|entity| wanted.is_none_or(|wanted| entity["data"]["type"] == wanted))
            .map(|entity| item_to_starlark(heap, entity))
            .collect();
        Ok(heap.alloc(AllocList(entities)))
    }

    /// The module or declaration `id`, as a dict (a copy), or `None`.
    fn entity<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let found = host.entities.iter().find(|entity| entity["id"] == id);
        Ok(item_to_starlark(heap, found.unwrap_or(&Json::Null)))
    }

    /// Removes the module or declaration `id`, what it contains when it is a module, and every relationship to or from
    /// them.
    fn remove<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let host = host(eval)?;
        known(host.entities, id)?;
        let mut removed = BTreeSet::from([id.to_owned()]);
        loop {
            let contained: Vec<String> = host
                .relationships
                .iter()
                .filter(|r| r["kind"] == "contains" && r["from"].as_str().is_some_and(|from| removed.contains(from)))
                .filter_map(|r| r["to"].as_str().map(str::to_owned))
                .filter(|to| !removed.contains(to))
                .collect();
            if contained.is_empty() {
                break;
            }
            removed.extend(contained);
        }
        host.entities
            .retain(|entity| !entity["id"].as_str().is_some_and(|id| removed.contains(id)));
        host.relationships.retain(|r| {
            let touches = |end: &str| r[end].as_str().is_some_and(|id| removed.contains(id));
            !touches("from") && !touches("to")
        });
        Ok(NoneType)
    }

    /// Sets the value `name` of the module or declaration `id` (its `data[name]`): a string, number, bool or `None`.
    /// The values the graph stage draws from the files, such as a resource's `type` or its arguments' `values`, aren't
    /// a script's to set.
    fn value<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        #[starlark(require = pos)] name: &str,
        #[starlark(require = pos)] value: Value<'v>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let value = to_data(value, "a value")?;
        if value.is_array() || value.is_object() {
            bail!("A module's or declaration's value is a string, number, bool or None, not a list or dict");
        } else if name.is_empty() {
            bail!("A value's name is a nonempty string, such as \"owner\"");
        } else if DRAWN.contains(&name) {
            bail!("{name:?} is a value the graph stage draws from the files: name the script's own, such as \"owner\"");
        }
        let host = host(eval)?;
        known(host.entities, id)?;
        let entity = host
            .entities
            .iter_mut()
            .find(|entity| entity["id"] == id)
            .ok_or_else(|| anyhow!("No module or declaration is named {id:?}"))?;
        if !entity["data"].is_object() {
            entity["data"] = json!({});
        }
        entity["data"][name] = value;
        Ok(NoneType)
    }

    /// Adds `entity`, a dict with at least an `id`, `kind` and `label`. Its evidence is that of the entities
    /// `evidence_from` names, then the script's line that added it; its confidence `derived` unless it says otherwise.
    fn add<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] entity: Value<'v>,
        #[starlark(require = named, default = UnpackList::default())] evidence_from: UnpackList<String>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        // Its `data` is free-form data, which the writer writes with its numbers exact; the rest is literal.
        let Some(dict) = DictRef::from_value(entity) else {
            bail!("add takes a dict: {{\"id\": ..., \"kind\": ..., \"label\": ...}}");
        };
        let mut fields = serde_json::Map::new();
        for (key, value) in dict.iter() {
            let Some(key) = key.unpack_str() else {
                bail!("add's entity's keys are strings, not {}", key.to_repr());
            };
            let field = if key == "data" {
                if DictRef::from_value(value).is_none() {
                    bail!("add's entity's data is a dict, not {} ({})", value.to_repr(), value.get_type());
                }
                to_data(value, "add's entity's data")?
            } else {
                to_json(value, &format!("add's entity's {key}"))?
            };
            fields.insert(key.to_owned(), field);
        }
        drop(dict);
        let evidence = script_evidence(eval)?;
        let host = host(eval)?;
        for field in ["id", "kind", "label"] {
            if !fields
                .get(field)
                .is_some_and(|value| value.as_str().is_some_and(|text| !text.is_empty()))
            {
                bail!("add's entity needs a nonempty string {field:?}");
            }
        }
        let id = fields["id"].as_str().unwrap_or_default().to_owned();
        if taken(host, &id) {
            bail!("Another item is already named {id:?}: give what the script adds a prefix of its own, such as \"team:\"");
        }
        let mut all = match fields.remove("evidence") {
            Some(Json::Array(items)) => items,
            None => vec![],
            Some(_) => bail!("add's entity's evidence is a list"),
        };
        for from in &evidence_from.items {
            let source =
                known(host.entities, from).map_err(|_| anyhow!("evidence_from names {from:?}, which no module or declaration is"))?;
            all.extend(source["evidence"].as_array().cloned().unwrap_or_default());
        }
        all.push(evidence);
        fields.insert("evidence".into(), Json::Array(all));
        fields
            .entry("confidence")
            .or_insert_with(|| json!(projections_extractor_starlark::DERIVED));
        host.entities.push(Json::Object(fields));
        Ok(NoneType)
    }

    /// Relates `source` to `target` with a relationship of `kind`, such as `contains`.
    fn relate<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] kind: &str,
        #[starlark(require = pos)] source: &str,
        #[starlark(require = pos)] target: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let evidence = script_evidence(eval)?;
        let host = host(eval)?;
        if kind.is_empty() {
            bail!("A relationship's kind is a nonempty string, such as \"contains\"");
        }
        known(host.entities, source)?;
        known(host.entities, target)?;
        let mut related = relationship(kind, source, target);
        let id = related["id"].as_str().unwrap_or_default().to_owned();
        if taken(host, &id) {
            bail!("{source:?} is already related to {target:?} by {kind:?}, or an item is named {id:?}");
        }
        related["confidence"] = json!(projections_extractor_starlark::DERIVED);
        related["evidence"] = json!([evidence]);
        host.relationships.push(related);
        Ok(NoneType)
    }

    /// Reports `message` as one of the extraction's warnings, at the declaration `at` names (where its file declares
    /// it), or else at the script's line.
    fn warn<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] message: &str,
        #[starlark(require = named, default = NoneOr::None)] at: NoneOr<&str>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let evidence = script_evidence(eval)?;
        let host = host(eval)?;
        let located = match at.into_option() {
            Some(id) => known(host.entities, id)?["evidence"][0].clone(),
            None => evidence,
        };
        let mut warning = Diagnostic::new(message);
        if let Some(source) = located["source"].as_str() {
            warning = warning.at(source, located["location"]["line"].as_u64());
        }
        warning.code = Some(host.stage.to_owned());
        host.runtime.warn(warning);
        Ok(NoneType)
    }
}

/// The evidence of the script's line a context method was called from.
fn script_evidence(eval: &mut Evaluator<'_, '_, '_>) -> anyhow::Result<Json> {
    let runtime = host(eval)?.runtime;
    Ok(runtime.evidence(eval))
}
