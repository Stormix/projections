//! The `graphql-schema` built-in's Starlark scripts (**experimental**, decision 0100): the module a script loads,
//! `@projections/graphql`, and the context its stages get over the [`Api`]. With the `scripts` feature.
//!
//! The module exports `graphql`: the stage names (`graphql.TYPES` is [`STAGE_TYPES`], and so on), a factory for each
//! stage (`graphql.types()`) and `graphql.defaults(options)`, the built-in's pipeline. A script's stage gets a context
//! whose methods read the declarations as plain dicts and lists (copies), each with the directives the schema applies
//! to it, where a convention such as `@internal` is written, and write through the same operations a Rust stage uses,
//! so a script can't leave a relationship pointing at a removed declaration.

use crate::api::{Api, Declaration, Pipeline, STAGE_DIRECTIVES, STAGE_SCHEMA, STAGE_TYPES, Stage, directives, schema, types};
use crate::syntax::{ConstValue, Directive};
use crate::{Options, collect, options};
use anyhow::{Result, anyhow, bail};
use projections_extractor_sdk::{Context, Diagnostic, numbers, relationship};
use projections_extractor_starlark::{
    Binding, Composed, Runtime, builtin_stage, compose, fields_to_starlark, new_pipeline, parsed, to_data, to_json,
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
use std::fmt::{self, Display};
use std::rc::Rc;

pub use projections_extractor_starlark::Script;

/// The module a script loads.
pub const SCRIPT_MODULE: &str = "@projections/graphql";

/// The major version of the script surface: the module's names, the context's methods and the stage names. It's `0`
/// while scripts are experimental, so any release may change it.
pub const SCRIPT_VERSION: u32 = 0;

/// What `graphql-schema` offers scripts.
pub const BINDING: Binding = Binding {
    extractor: crate::EXTRACTOR,
    module: SCRIPT_MODULE,
    symbol: "graphql",
    version: SCRIPT_VERSION,
    members: graphql_module,
};

/// The extraction `script` composes, of the schema the files the definition selects define at the revision `cx`
/// examines: as [`collect`] gives it, with the pipeline the script's `pipeline(options, inputs)` returns, and the
/// warnings its stages reported.
pub fn collect_script(cx: &Context, script: &Script) -> Result<Json> {
    // A script is repository code: however the extractor is invoked, it runs only when the run is trusted.
    cx.require_trust()?;
    let definition = cx.definition();
    let options = options(definition)?;
    let inputs = crate::options::script_inputs(definition);
    let (stages, runtime) = compose(script, &BINDING, &options_json(&options), &inputs)?;
    let pipeline = Pipeline::from(stages.into_iter().map(|stage| made(stage, &runtime)).collect::<Result<Vec<_>>>()?);
    let extraction = collect(cx, |_| pipeline);
    for warning in runtime.take_warnings() {
        cx.warn(warning);
    }
    extraction
}

/// The options a script's `pipeline` receives, as the built-in read them.
fn options_json(options: &Options) -> Json {
    json!({"paths": options.paths, "exclude": options.exclude})
}

/// The stage `composed` names: one of the built-in's own, made by its factory, or the script's, run over the context.
fn made(composed: Composed, runtime: &Rc<Runtime>) -> Result<Stage> {
    match composed {
        Composed::Builtin { name, .. } => builtin(&name),
        Composed::Script { name, run } => {
            let runtime = Rc::clone(runtime);
            let stage = name.clone();
            Ok(Stage::new(&name, move |api| {
                let mut host = Host {
                    api,
                    runtime: &runtime,
                    stage: &stage,
                };
                runtime.run_stage(&stage, &run, ApiContext, &mut host)
            }))
        }
    }
}

/// The built-in's own stage `name`, made by its factory.
fn builtin(name: &str) -> Result<Stage> {
    Ok(match name {
        STAGE_SCHEMA => schema(),
        STAGE_TYPES => types(),
        STAGE_DIRECTIVES => directives(),
        _ => bail!("graphql-schema has no stage named {name}"),
    })
}

/// The members of `graphql`: the stage names, a factory for each stage, and `defaults`.
#[starlark_module]
fn graphql_module(builder: &mut GlobalsBuilder) {
    const SCHEMA: &str = STAGE_SCHEMA;
    const TYPES: &str = STAGE_TYPES;
    const DIRECTIVES: &str = STAGE_DIRECTIVES;
    /// The major version of the script surface this CLI offers.
    const VERSION: i32 = SCRIPT_VERSION as i32;

    /// The built-in's pipeline: its stages in order. `options` select the files, which none of the stages takes.
    fn defaults<'v>(options: Value<'v>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        to_json(options, "options")?;
        let stages = [STAGE_SCHEMA, STAGE_TYPES, STAGE_DIRECTIVES]
            .into_iter()
            .map(|name| builtin_stage(heap, name, json!({})))
            .collect();
        Ok(new_pipeline(heap, stages))
    }

    /// The schema stage: the schema declaration, its root operation types.
    fn schema<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_SCHEMA, json!({})))
    }

    /// The types stage: each named type, and the fields, input fields and enum values it contains.
    fn types<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_TYPES, json!({})))
    }

    /// The directives stage: each directive definition.
    fn directives<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_DIRECTIVES, json!({})))
    }
}

/// What a script's stage changes through its context: the [`Api`], and the run it's part of. The evaluator holds it
/// while the stage runs, and the context's methods reach it there.
#[derive(ProvidesStaticType)]
struct Host<'a> {
    api: &'a mut Api,
    runtime: &'a Runtime,
    stage: &'a str,
}

/// The context a script's stage function receives: its methods read and change the [`Api`] the stage runs over.
#[derive(Debug, ProvidesStaticType, NoSerialize, allocative::Allocative, StarlarkPagablePanic)]
struct ApiContext;

starlark_simple_value!(ApiContext);

impl Display for ApiContext {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "graphql.context")
    }
}

#[starlark_value(type = "graphql.context")]
impl<'v> StarlarkValue<'v> for ApiContext {
    fn get_methods() -> Option<&'static Methods> {
        starlark::methods_static!(METHODS = context_methods);
        Some(METHODS.methods())
    }
}

/// The run's host, which the evaluator holds while a stage runs.
fn host<'a, 'e>(eval: &'a mut Evaluator<'_, '_, 'e>) -> anyhow::Result<&'a mut Host<'e>> {
    eval.extra_mut
        .as_deref_mut()
        .and_then(|extra| extra.downcast_mut::<Host<'e>>())
        .ok_or_else(|| anyhow!("The context is only usable while its stage runs"))
}

/// The declaration `id`, or a failure saying no declaration is named so.
fn known<'a>(api: &'a Api, id: &str) -> anyhow::Result<&'a Declaration> {
    api.declarations
        .iter()
        .find(|declaration| declaration.id() == id)
        .ok_or_else(|| anyhow!("No declaration is named {id:?}"))
}

/// Whether an item, a declaration or a relationship, already has the ID `id`: they share one namespace.
fn taken(api: &Api, id: &str) -> bool {
    api.declarations.iter().any(|declaration| declaration.id() == id) || api.relationships.iter().any(|r| r["id"] == id)
}

/// `value`, a constant the schema writes, as JSON text: GraphQL's numbers are JSON's, so [`numbers::parse`] reads them
/// exact; an enum value is its name, and a variable (only operations use one) its `$name`.
fn const_text(value: &ConstValue) -> String {
    let quoted = |text: &str| Json::from(text).to_string();
    match value {
        ConstValue::Int(text) | ConstValue::Float(text) => text.clone(),
        ConstValue::String(text) | ConstValue::Enum(text) => quoted(text),
        ConstValue::Variable(name) => quoted(&format!("${name}")),
        ConstValue::Boolean(value) => value.to_string(),
        ConstValue::Null => "null".to_owned(),
        ConstValue::List(items) => format!("[{}]", items.iter().map(const_text).collect::<Vec<_>>().join(",")),
        ConstValue::Object(fields) => format!(
            "{{{}}}",
            fields
                .iter()
                .map(|(name, value)| format!("{}:{}", quoted(name), const_text(value)))
                .collect::<Vec<_>>()
                .join(",")
        ),
    }
}

/// The directives applied to the declaration `id`, as a script reads them: each its `name` (without `@`) and its
/// `arguments`, a dict from each argument's name to its value, in the form an item's data holds. A number no JSON
/// number holds (`1e400`) fails, naming where it is, rather than being read as something else.
fn directives_value(id: &str, directives: &[Directive]) -> anyhow::Result<Json> {
    let mut listed = Vec::with_capacity(directives.len());
    for directive in directives {
        let mut arguments = serde_json::Map::new();
        for (name, value) in &directive.arguments {
            let text = const_text(value);
            let read = numbers::parse(&text).map_err(|_| {
                anyhow!(
                    "{id}'s directive @{} has an argument {name}: {text} that no JSON number holds",
                    directive.name
                )
            })?;
            arguments.insert(name.clone(), read);
        }
        listed.push(json!({"name": parsed(&Json::from(directive.name.as_str())), "arguments": arguments}));
    }
    Ok(Json::Array(listed))
}

/// A declaration as `declarations()` and `declaration(id)` give it: a copy of its entity, its `data` as the schema
/// wrote it, and the `directives` applied to it, which aren't part of the extraction.
fn declaration_value<'v>(heap: Heap<'v>, declaration: &Declaration) -> anyhow::Result<Value<'v>> {
    let mut entity = declaration.entity.clone();
    entity["directives"] = directives_value(declaration.id(), &declaration.directives)?;
    Ok(fields_to_starlark(heap, &entity, &["data", "directives"]))
}

#[starlark_module]
fn context_methods(builder: &mut MethodsBuilder) {
    /// The declarations read so far, in order, as dicts (copies): each an `api/v0` entity, with the `directives`
    /// applied to it. With `kind`, only those of that kind (`object`, `interface`, `union`, `enum`, `input`, `scalar`,
    /// `field`, `value`, `directive` or `schema`).
    fn declarations<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = named, default = NoneOr::None)] kind: NoneOr<&str>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let kind = kind.into_option();
        let declarations: Vec<Value<'v>> = host
            .api
            .declarations
            .iter()
            .filter(|declaration| kind.is_none_or(|kind| declaration.entity["kind"] == kind))
            .map(|declaration| declaration_value(heap, declaration))
            .collect::<anyhow::Result<_>>()?;
        Ok(heap.alloc(AllocList(declarations)))
    }

    /// The declaration `id`, as a dict (a copy), or `None`.
    fn declaration<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        Ok(match host.api.declarations.iter().find(|declaration| declaration.id() == id) {
            Some(declaration) => declaration_value(heap, declaration)?,
            None => Value::new_none(),
        })
    }

    /// Removes the declaration `id`, the members it contains, and every relationship to or from them.
    fn remove<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let host = host(eval)?;
        known(host.api, id)?;
        host.api.remove(id);
        Ok(NoneType)
    }

    /// Adds the attribute `name`, `value` to the declaration `id`, where the built-in writes the directives it applies.
    fn attribute<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        #[starlark(require = pos)] name: &str,
        #[starlark(require = pos)] value: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let host = host(eval)?;
        known(host.api, id)?;
        if name.is_empty() {
            bail!("An attribute's name is a nonempty string");
        }
        // An attribute is data, which holds strings as a parsed document's are: its name and value both.
        let (name, value) = (parsed(&Json::from(name)), parsed(&Json::from(value)));
        let declaration = host.api.declaration(id).ok_or_else(|| anyhow!("No declaration is named {id:?}"))?;
        declaration.attribute(name.as_str().unwrap_or_default(), value.as_str().unwrap_or_default());
        Ok(NoneType)
    }

    /// Adds `entity`, a dict with at least an `id`, `kind` and `label`, as a declaration. Its evidence is that of the
    /// declarations `evidence_from` names, then the script's line that added it; its confidence `derived` unless it
    /// says otherwise.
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
                // An item's data is a dict, which the built-in's own stages add to.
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
        if taken(host.api, &id) {
            bail!("Another item is already named {id:?}: give what the script adds a prefix of its own, such as \"team:\"");
        }
        let mut all = match fields.remove("evidence") {
            Some(Json::Array(items)) => items,
            None => vec![],
            Some(_) => bail!("add's entity's evidence is a list"),
        };
        for from in &evidence_from.items {
            let source = known(host.api, from).map_err(|_| anyhow!("evidence_from names {from:?}, which no declaration is"))?;
            all.extend(source.entity["evidence"].as_array().cloned().unwrap_or_default());
        }
        all.push(evidence);
        fields.insert("evidence".into(), Json::Array(all));
        fields
            .entry("confidence")
            .or_insert_with(|| json!(projections_extractor_starlark::DERIVED));
        host.api.declarations.push(Declaration::new(Json::Object(fields)));
        Ok(NoneType)
    }

    /// Relates the declaration `source` to `target` with a relationship of `kind`, such as `contains`.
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
        known(host.api, source)?;
        known(host.api, target)?;
        let mut related = relationship(kind, source, target);
        let id = related["id"].as_str().unwrap_or_default().to_owned();
        if taken(host.api, &id) {
            bail!("{source:?} is already related to {target:?} by {kind:?}, or an item is named {id:?}");
        }
        related["confidence"] = json!(projections_extractor_starlark::DERIVED);
        related["evidence"] = json!([evidence]);
        host.api.relationships.push(related);
        Ok(NoneType)
    }

    /// Reports `message` as one of the extraction's warnings, at the declaration `at` names (where the schema declares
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
            Some(id) => known(host.api, id)?.entity["evidence"][0].clone(),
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
