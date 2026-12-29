//! The `openapi-spec` built-in's Starlark scripts (**experimental**, decision 0100): the module a script loads,
//! `@projections/openapi`, and the context its stages get over the [`Api`]. With the `scripts` feature.
//!
//! The module exports `openapi`: the stage names (`openapi.OPERATIONS` is [`STAGE_OPERATIONS`], and so on), a factory
//! for each stage (`openapi.operations()`, `openapi.extensions(patterns)`) and `openapi.defaults(options)`, the
//! built-in's pipeline. A script's stage gets a context whose methods read the declarations as plain dicts and lists
//! (copies) and write through the same operations a Rust stage uses, so a script can't leave a relationship pointing at
//! a removed declaration.

use crate::api::{
    Api, Declaration, Pipeline, STAGE_EXTENSIONS, STAGE_OPERATIONS, STAGE_SCHEMAS, STAGE_SECURITY, STAGE_SHARED, Stage, extensions,
    operations, schemas, security, shared,
};
use crate::{Options, collect, options};
use allocative::Allocative;
use anyhow::{Result, anyhow, bail};
use projections_extractor_sdk::{Context, Diagnostic, relationship};
use projections_extractor_starlark::{
    Binding, Composed, Runtime, builtin_stage, compose, fields_to_starlark, new_pipeline, parsed, to_data, to_json, to_starlark,
};
use starlark::any::ProvidesStaticType;
use starlark::environment::{GlobalsBuilder, Methods, MethodsBuilder};
use starlark::eval::Evaluator;
use starlark::values::dict::DictRef;
use starlark::values::list::{AllocList, UnpackList};
use starlark::values::none::{NoneOr, NoneType};
use starlark::values::{Heap, NoSerialize, StarlarkPagablePanic, StarlarkValue, Value, starlark_value};
use starlark::{starlark_module, starlark_simple_value};

pub use projections_extractor_starlark::Script;
use serde_json::{Value as Json, json};
use std::fmt::{self, Display};
use std::rc::Rc;

/// The module a script loads.
pub const SCRIPT_MODULE: &str = "@projections/openapi";

/// The major version of the script surface: the module's names, the context's methods and the stage names. It's `0`
/// while scripts are experimental, so any release may change it.
pub const SCRIPT_VERSION: u32 = 0;

/// What `openapi-spec` offers scripts.
pub const BINDING: Binding = Binding {
    extractor: crate::EXTRACTOR,
    module: SCRIPT_MODULE,
    symbol: "openapi",
    version: SCRIPT_VERSION,
    members: openapi_module,
};

/// The extraction `script` composes, of the document the definition names at the revision `cx` examines: as
/// [`collect`] gives it, with the pipeline the script's `pipeline(options, inputs)` returns, and the warnings its stages
/// reported.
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

/// The options a script's `pipeline` receives, as `defaults` reads them.
fn options_json(options: &Options) -> Json {
    json!({"document": options.document, "extensions": options.extensions})
}

/// The stage `composed` names: one of the built-in's own, made by its factory, or the script's, run over the context.
fn made(composed: Composed, runtime: &Rc<Runtime>) -> Result<Stage> {
    match composed {
        Composed::Builtin { name, options } => builtin(&name, &options),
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

/// The built-in's own stage `name`, made with `options`, its factory's arguments.
fn builtin(name: &str, options: &Json) -> Result<Stage> {
    Ok(match name {
        STAGE_EXTENSIONS => extensions(patterns(&options["patterns"])?),
        STAGE_OPERATIONS => operations(),
        STAGE_SHARED => shared(),
        STAGE_SCHEMAS => schemas(),
        STAGE_SECURITY => security(),
        _ => bail!("openapi-spec has no stage named {name}"),
    })
}

/// The `x-` extension patterns `value` lists.
fn patterns(value: &Json) -> Result<Vec<String>> {
    let patterns: Vec<String> = match value {
        Json::Null => vec![],
        Json::Array(items) => items
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| anyhow!("extensions takes a list of strings"))
            })
            .collect::<Result<_>>()?,
        _ => bail!("extensions takes a list of x- extension names, each exact or a prefix ending in *"),
    };
    crate::options::check_extensions(&patterns)?;
    Ok(patterns)
}

/// The members of `openapi`: the stage names, a factory for each stage, and `defaults`.
#[starlark_module]
fn openapi_module(builder: &mut GlobalsBuilder) {
    const EXTENSIONS: &str = STAGE_EXTENSIONS;
    const OPERATIONS: &str = STAGE_OPERATIONS;
    const SHARED: &str = STAGE_SHARED;
    const SCHEMAS: &str = STAGE_SCHEMAS;
    const SECURITY: &str = STAGE_SECURITY;
    /// The major version of the script surface this CLI offers.
    const VERSION: i32 = SCRIPT_VERSION as i32;

    /// The built-in's pipeline: its stages in order, the extensions stage keeping the `x-` extensions
    /// `options["extensions"]` names.
    fn defaults<'v>(options: Value<'v>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        let options = to_json(options, "options")?;
        let patterns = patterns(&options["extensions"])?;
        let stages = vec![
            builtin_stage(heap, STAGE_EXTENSIONS, json!({"patterns": patterns})),
            builtin_stage(heap, STAGE_OPERATIONS, json!({})),
            builtin_stage(heap, STAGE_SHARED, json!({})),
            builtin_stage(heap, STAGE_SCHEMAS, json!({})),
            builtin_stage(heap, STAGE_SECURITY, json!({})),
        ];
        Ok(new_pipeline(heap, stages))
    }

    /// The extensions stage: keeps the `x-` extensions `patterns` names (exact, or prefixes ending in `*`) as
    /// attributes of the declarations read after it.
    fn extensions<'v>(patterns: UnpackList<String>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        crate::options::check_extensions(&patterns.items)?;
        Ok(builtin_stage(heap, STAGE_EXTENSIONS, json!({"patterns": patterns.items})))
    }

    /// The operations stage: each operation and webhook, and the members it declares in place.
    fn operations<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_OPERATIONS, json!({})))
    }

    /// The shared stage: each shared parameter, request body and response.
    fn shared<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_SHARED, json!({})))
    }

    /// The schemas stage: each named schema, its properties and an enum's values.
    fn schemas<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_SCHEMAS, json!({})))
    }

    /// The security stage: each security scheme.
    fn security<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_SECURITY, json!({})))
    }
}

/// What a script's stage changes through its context: the [`Api`], whatever document it borrows, and the run it's
/// part of. The evaluator holds it while the stage runs, and the context's methods reach it there.
#[derive(ProvidesStaticType)]
struct Host<'a> {
    api: &'a mut (dyn State + 'a),
    runtime: &'a Runtime,
    stage: &'a str,
}

/// The operations on an [`Api`] a script's context offers, without the document's lifetime, which the evaluator can't
/// hold.
trait State {
    fn entities(&self) -> Vec<&Json>;
    /// Each declaration's entity and the document's object it was read from, if any, in order.
    fn declarations(&self) -> Vec<(&Json, Option<&Json>)>;
    fn object(&self, id: &str) -> Option<Option<&Json>>;
    fn security(&self, entity: &Json, object: Option<&Json>) -> Option<Json>;
    fn remove(&mut self, id: &str);
    fn attribute(&mut self, id: &str, name: &str, value: &str);
    fn add(&mut self, entity: Json);
    fn relationships(&self) -> &[Json];
    fn relate(&mut self, relationship: Json);
}

impl State for Api<'_> {
    fn entities(&self) -> Vec<&Json> {
        self.declarations.iter().map(|declaration| &declaration.entity).collect()
    }

    fn object(&self, id: &str) -> Option<Option<&Json>> {
        self.declarations
            .iter()
            .find(|declaration| declaration.id() == id)
            .map(|declaration| declaration.object)
    }

    fn declarations(&self) -> Vec<(&Json, Option<&Json>)> {
        self.declarations
            .iter()
            .map(|declaration| (&declaration.entity, declaration.object))
            .collect()
    }

    /// An operation's or webhook's security, as OpenAPI writes it: its object's own, else the document's, else `null`.
    /// One a script added has no object, so the document's applies.
    fn security(&self, entity: &Json, object: Option<&Json>) -> Option<Json> {
        if entity["kind"] != "operation" && entity["kind"] != "webhook" {
            return None;
        }
        let declared = object
            .and_then(|object| object.get("security"))
            .or_else(|| self.document.root.get("security"));
        Some(declared.cloned().unwrap_or(Json::Null))
    }

    fn remove(&mut self, id: &str) {
        Api::remove(self, id);
    }

    fn attribute(&mut self, id: &str, name: &str, value: &str) {
        if let Some(declaration) = self.declaration(id) {
            declaration.attribute(name, value);
        }
    }

    fn add(&mut self, entity: Json) {
        self.declarations.push(Declaration::new(entity));
    }

    fn relationships(&self) -> &[Json] {
        &self.relationships
    }

    fn relate(&mut self, relationship: Json) {
        self.relationships.push(relationship);
    }
}

/// The context a script's stage function receives: its methods read and change the [`Api`] the stage runs over.
#[derive(Debug, ProvidesStaticType, NoSerialize, Allocative, StarlarkPagablePanic)]
struct ApiContext;

starlark_simple_value!(ApiContext);

impl Display for ApiContext {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "openapi.context")
    }
}

#[starlark_value(type = "openapi.context")]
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

/// That `id` names a declaration, or a failure saying it doesn't.
fn known(state: &dyn State, id: &str) -> anyhow::Result<()> {
    if state.object(id).is_none() {
        bail!("No declaration is named {id:?}");
    }
    Ok(())
}

/// A declaration as `declarations()` and `declaration(id)` give it: a copy of its entity, its `data` as the document
/// wrote it. An operation's or webhook's also carries `security`, what it requires as OpenAPI writes it (its own
/// `security`, else the document's, or `None` when neither declares one), so a script needn't parse the `security`
/// attribute's text.
fn declaration_value<'v>(heap: Heap<'v>, state: &dyn State, entity: &Json, object: Option<&Json>) -> Value<'v> {
    match state.security(entity, object) {
        Some(security) => {
            let mut entity = entity.clone();
            entity["security"] = security;
            fields_to_starlark(heap, &entity, &["data", "security"])
        }
        None => fields_to_starlark(heap, entity, &["data"]),
    }
}

#[starlark_module]
fn context_methods(builder: &mut MethodsBuilder) {
    /// The declarations read so far, in order, as dicts (copies): each an `api/v0` entity. With `kind`, only those of
    /// that kind (`operation`, `webhook`, `type`, `member`, …).
    fn declarations<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = named, default = NoneOr::None)] kind: NoneOr<&str>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let kind = kind.into_option();
        let entities: Vec<Value<'v>> = host
            .api
            .declarations()
            .into_iter()
            .filter(|(entity, _)| kind.is_none_or(|kind| entity["kind"] == kind))
            .map(|(entity, object)| declaration_value(heap, &*host.api, entity, object))
            .collect();
        Ok(heap.alloc(AllocList(entities)))
    }

    /// The declaration `id`, as a dict (a copy), or `None`.
    fn declaration<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let found = host.api.declarations().into_iter().find(|(entity, _)| entity["id"] == id);
        let (entity, object) = found.unwrap_or((&Json::Null, None));
        Ok(declaration_value(heap, &*host.api, entity, object))
    }

    /// The object of the document the declaration `id` was read from (an operation, a parameter, a schema, a
    /// security scheme), as a dict (a copy): `{}` for a declaration without one of its own, such as an enum's value.
    fn object<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let object = host.api.object(id).ok_or_else(|| anyhow!("No declaration is named {id:?}"))?;
        Ok(to_starlark(heap, object.unwrap_or(&json!({}))))
    }

    /// Removes the declaration `id`, the members it contains, through any depth, and every relationship to or from
    /// them.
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

    /// Adds the attribute `name`, `value` to the declaration `id`, where the built-in writes the `x-` extensions it
    /// keeps.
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
        host.api
            .attribute(id, name.as_str().unwrap_or_default(), value.as_str().unwrap_or_default());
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
        let mut entity = Json::Object(fields);
        let evidence = script_evidence(eval)?;
        let host = host(eval)?;
        let Some(fields) = entity.as_object_mut() else {
            bail!("add takes a dict: {{\"id\": ..., \"kind\": ..., \"label\": ...}}");
        };
        for field in ["id", "kind", "label"] {
            if !fields
                .get(field)
                .is_some_and(|value| value.as_str().is_some_and(|text| !text.is_empty()))
            {
                bail!("add's entity needs a nonempty string {field:?}");
            }
        }
        let id = fields["id"].as_str().unwrap_or_default().to_owned();
        if host.api.object(&id).is_some() || host.api.relationships().iter().any(|r| r["id"] == id.as_str()) {
            bail!("Another item is already named {id:?}: give what the script adds a prefix of its own, such as \"team:\"");
        }
        let mut all = match fields.remove("evidence") {
            Some(Json::Array(items)) => items,
            None => vec![],
            Some(_) => bail!("add's entity's evidence is a list"),
        };
        for from in &evidence_from.items {
            let entities = host.api.entities();
            let source = entities
                .iter()
                .find(|entity| entity["id"] == from.as_str())
                .ok_or_else(|| anyhow!("evidence_from names {from:?}, which no declaration is"))?;
            all.extend(source["evidence"].as_array().cloned().unwrap_or_default());
        }
        all.push(evidence);
        fields.insert("evidence".into(), Json::Array(all));
        fields
            .entry("confidence")
            .or_insert_with(|| json!(projections_extractor_starlark::DERIVED));
        host.api.add(entity);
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
        if host.api.relationships().iter().any(|r| r["id"] == related["id"]) {
            bail!("{source:?} is already related to {target:?} by {kind:?}");
        } else if let Some(id) = related["id"].as_str().filter(|id| host.api.object(id).is_some()) {
            // Entities and relationships share one namespace of IDs.
            bail!("A declaration is already named {id:?}, the ID this relationship would have");
        }
        related["confidence"] = json!(projections_extractor_starlark::DERIVED);
        related["evidence"] = json!([evidence]);
        host.api.relate(related);
        Ok(NoneType)
    }

    /// Reports `message` as one of the extraction's warnings, at the declaration `at` names (where the document
    /// declares it), or else at the script's line.
    fn warn<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] message: &str,
        #[starlark(require = named, default = NoneOr::None)] at: NoneOr<&str>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let evidence = script_evidence(eval)?;
        let host = host(eval)?;
        let located = match at.into_option() {
            Some(id) => {
                known(host.api, id)?;
                let entities = host.api.entities();
                let entity = entities
                    .iter()
                    .find(|entity| entity["id"] == id)
                    .copied()
                    .cloned()
                    .unwrap_or_default();
                entity["evidence"][0].clone()
            }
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
