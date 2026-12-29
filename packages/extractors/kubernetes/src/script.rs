//! The `kubernetes-resources` built-in's Starlark scripts (**experimental**, decision 0100): the module a script loads,
//! `@projections/kubernetes`, and the context its stages get over the [`Cluster`]. With the `scripts` feature.
//!
//! The module exports `kubernetes`: the stage names (`kubernetes.WORKLOADS` is [`STAGE_WORKLOADS`], and so on), a
//! factory for each stage (`kubernetes.workloads()`) and `kubernetes.defaults(options)`, the built-in's pipeline. A
//! script's stage gets a context whose methods read the resources as plain dicts and lists (copies) and write through
//! the same operations a Rust stage uses, so a script can't leave a relationship pointing at a removed resource.

use crate::cluster::{Cluster, Reference, Resource};
use crate::pipeline::{
    Pipeline, STAGE_ACCESS, STAGE_NAMESPACES, STAGE_NETWORKING, STAGE_SCALING, STAGE_WORKLOADS, Stage, access, namespaces, networking,
    scaling, workloads,
};
use crate::values::{LAST_APPLIED, SENSITIVE};
use crate::{Options, collect, options};
use anyhow::{Result, anyhow, bail};
use projections_extractor_sdk::{Context, Diagnostic, relationship};
use projections_extractor_starlark::{
    Binding, Composed, Runtime, builtin_stage, compose, item_to_starlark, new_pipeline, parsed, to_data, to_json, to_starlark,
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
pub const SCRIPT_MODULE: &str = "@projections/kubernetes";

/// The major version of the script surface: the module's names, the context's methods and the stage names. It's `0`
/// while scripts are experimental, so any release may change it.
pub const SCRIPT_VERSION: u32 = 0;

/// What `kubernetes-resources` offers scripts.
pub const BINDING: Binding = Binding {
    extractor: crate::EXTRACTOR,
    module: SCRIPT_MODULE,
    symbol: "kubernetes",
    version: SCRIPT_VERSION,
    members: kubernetes_module,
};

/// The extraction `script` composes, of the manifests the definition selects at the revision `cx` examines: as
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

/// The options a script's `pipeline` receives, as the built-in read them.
fn options_json(options: &Options) -> Json {
    json!({
        "paths": options.paths,
        "exclude": options.exclude,
        "renderedManifestsPath": options.rendered_manifests_path,
        "namespace": options.namespace,
        "helm": options.helm,
    })
}

/// The stage `composed` names: one of the built-in's own, made by its factory, or the script's, run over the context.
fn made(composed: Composed, runtime: &Rc<Runtime>) -> Result<Stage> {
    match composed {
        Composed::Builtin { name, .. } => builtin(&name),
        Composed::Script { name, run } => {
            let runtime = Rc::clone(runtime);
            let stage = name.clone();
            Ok(Stage::new(&name, move |cluster| {
                let mut host = Host {
                    cluster,
                    runtime: &runtime,
                    stage: &stage,
                };
                runtime.run_stage(&stage, &run, ClusterContext, &mut host)
            }))
        }
    }
}

/// The built-in's own stage `name`, made by its factory.
fn builtin(name: &str) -> Result<Stage> {
    Ok(match name {
        STAGE_NAMESPACES => namespaces(),
        STAGE_NETWORKING => networking(),
        STAGE_WORKLOADS => workloads(),
        STAGE_SCALING => scaling(),
        STAGE_ACCESS => access(),
        _ => bail!("kubernetes-resources has no stage named {name}"),
    })
}

/// The members of `kubernetes`: the stage names, a factory for each stage, and `defaults`.
#[starlark_module]
fn kubernetes_module(builder: &mut GlobalsBuilder) {
    const NAMESPACES: &str = STAGE_NAMESPACES;
    const NETWORKING: &str = STAGE_NETWORKING;
    const WORKLOADS: &str = STAGE_WORKLOADS;
    const SCALING: &str = STAGE_SCALING;
    const ACCESS: &str = STAGE_ACCESS;
    /// The major version of the script surface this CLI offers.
    const VERSION: i32 = SCRIPT_VERSION as i32;

    /// The built-in's pipeline: its stages in order. `options` select the manifests, which none of the stages takes.
    fn defaults<'v>(options: Value<'v>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        to_json(options, "options")?;
        let stages = [STAGE_NAMESPACES, STAGE_NETWORKING, STAGE_WORKLOADS, STAGE_SCALING, STAGE_ACCESS]
            .into_iter()
            .map(|name| builtin_stage(heap, name, json!({})))
            .collect();
        Ok(new_pipeline(heap, stages))
    }

    /// The namespaces stage: puts each namespace around the objects in it.
    fn namespaces<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_NAMESPACES, json!({})))
    }

    /// The networking stage: refers each Ingress to its Services and Secrets, and each Service to the workloads it
    /// selects.
    fn networking<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_NETWORKING, json!({})))
    }

    /// The workloads stage: refers each workload to the ConfigMaps, Secrets, volume claims and ServiceAccount its pods
    /// run with.
    fn workloads<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_WORKLOADS, json!({})))
    }

    /// The scaling stage: refers each HorizontalPodAutoscaler to what it scales.
    fn scaling<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_SCALING, json!({})))
    }

    /// The access stage: refers each role binding to its role and ServiceAccounts.
    fn access<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_ACCESS, json!({})))
    }
}

/// What a script's stage changes through its context: the [`Cluster`], and the run it's part of. The evaluator holds
/// it while the stage runs, and the context's methods reach it there.
#[derive(ProvidesStaticType)]
struct Host<'a> {
    cluster: &'a mut Cluster,
    runtime: &'a Runtime,
    stage: &'a str,
}

/// The context a script's stage function receives: its methods read and change the [`Cluster`] the stage runs over.
#[derive(Debug, ProvidesStaticType, NoSerialize, allocative::Allocative, StarlarkPagablePanic)]
struct ClusterContext;

starlark_simple_value!(ClusterContext);

impl Display for ClusterContext {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "kubernetes.context")
    }
}

#[starlark_value(type = "kubernetes.context")]
impl<'v> StarlarkValue<'v> for ClusterContext {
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

/// The resource `id`, or a failure saying no resource is named so.
fn known<'c>(cluster: &'c Cluster, id: &str) -> anyhow::Result<&'c Resource> {
    cluster
        .resources
        .iter()
        .find(|resource| resource.id() == id)
        .ok_or_else(|| anyhow!("No resource is named {id:?}"))
}

/// The object a resource was read from, as a script reads it: a Secret's `data` and `stringData` values, and the
/// `kubectl.kubernetes.io/last-applied-configuration` annotation that can hold a copy of them, read [`SENSITIVE`], since
/// the built-in never copies them and a script can't either.
fn readable(resource: &Resource) -> Json {
    let Some(object) = &resource.object else {
        return json!({});
    };
    let mut value = object.value.clone();
    if object.kind() == "Secret" && object.group().is_empty() {
        for field in ["data", "stringData"] {
            if let Some(entries) = value.get_mut(field).and_then(Json::as_object_mut) {
                entries.values_mut().for_each(|entry| *entry = json!(SENSITIVE));
            }
        }
        if let Some(applied) = value
            .pointer_mut("/metadata/annotations")
            .and_then(|annotations| annotations.get_mut(LAST_APPLIED))
        {
            *applied = json!(SENSITIVE);
        }
    }
    value
}

#[starlark_module]
fn context_methods(builder: &mut MethodsBuilder) {
    /// The resources read so far, in order, as dicts (copies): each an `architecture/v0` entity. With `type`, only
    /// those of that type, as their `data["type"]` says (`Deployment`, `Service`, `networking.k8s.io/Ingress`, …).
    fn resources<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = named, default = NoneOr::None)] r#type: NoneOr<&str>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let wanted = r#type.into_option();
        let resources: Vec<Value<'v>> = host
            .cluster
            .resources
            .iter()
            .filter(|resource| wanted.is_none_or(|wanted| resource.entity["data"]["type"] == wanted))
            .map(|resource| item_to_starlark(heap, &resource.entity))
            .collect();
        Ok(heap.alloc(AllocList(resources)))
    }

    /// The resource `id`, as a dict (a copy), or `None`.
    fn resource<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let entity = host.cluster.resources.iter().find(|resource| resource.id() == id);
        Ok(item_to_starlark(heap, entity.map_or(&Json::Null, |resource| &resource.entity)))
    }

    /// The object of the manifest the resource `id` was read from, as a dict (a copy): `{}` for a namespace no
    /// manifest declares. A Secret's values read `(sensitive value)`.
    fn object<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let object = readable(known(host.cluster, id)?);
        Ok(to_starlark(heap, &object))
    }

    /// Removes the resource `id`, what it contains when it is a namespace, and every relationship to or from them.
    fn remove<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let host = host(eval)?;
        known(host.cluster, id)?;
        host.cluster.remove(id);
        Ok(NoneType)
    }

    /// Sets the value `name` of the resource `id` (its `data["values"][name]`), where the built-in writes the object's
    /// fields: a string, number, bool or `None`.
    fn value<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] id: &str,
        #[starlark(require = pos)] name: &str,
        #[starlark(require = pos)] value: Value<'v>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let value = to_data(value, "a value")?;
        if value.is_array() || value.is_object() {
            bail!("A resource's value is a string, number, bool or None, not a list or dict");
        } else if name.is_empty() {
            bail!("A value's name is a nonempty string, such as \"spec.replicas\"");
        }
        let host = host(eval)?;
        known(host.cluster, id)?;
        let resource = host.cluster.resource(id).ok_or_else(|| anyhow!("No resource is named {id:?}"))?;
        let data = &mut resource.entity["data"];
        if !data["values"].is_object() {
            data["values"] = json!({});
        }
        // A value's name is data too, which holds strings as a parsed manifest's are.
        let name = parsed(&Json::from(name));
        data["values"][name.as_str().unwrap_or_default()] = value;
        Ok(NoneType)
    }

    /// Adds `entity`, a dict with at least an `id`, `kind` and `label`, as a resource. Its evidence is that of the
    /// resources `evidence_from` names, then the script's line that added it; its confidence `derived` unless it says
    /// otherwise.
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
                // A resource's data is a dict, which the built-in's own stages add to.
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
        if host.cluster.taken(&id) {
            bail!("Another item is already named {id:?}: give what the script adds a prefix of its own, such as \"team:\"");
        }
        let mut all = match fields.remove("evidence") {
            Some(Json::Array(items)) => items,
            None => vec![],
            Some(_) => bail!("add's entity's evidence is a list"),
        };
        for from in &evidence_from.items {
            let source = known(host.cluster, from).map_err(|_| anyhow!("evidence_from names {from:?}, which no resource is"))?;
            all.extend(source.entity["evidence"].as_array().cloned().unwrap_or_default());
        }
        all.push(evidence);
        fields.insert("evidence".into(), Json::Array(all));
        fields
            .entry("confidence")
            .or_insert_with(|| json!(projections_extractor_starlark::DERIVED));
        host.cluster.resources.push(Resource {
            entity: Json::Object(fields),
            object: None,
        });
        Ok(NoneType)
    }

    /// Refers the resource `source` to `target` through its `field` (such as `spec.template.spec.serviceAccountName`),
    /// as the built-in's stages do: several references between two resources are one `references` relationship, which
    /// lists the fields that make them.
    fn refer<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] source: &str,
        #[starlark(require = pos)] target: &str,
        #[starlark(require = pos)] field: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let host = host(eval)?;
        known(host.cluster, source)?;
        known(host.cluster, target)?;
        if field.is_empty() {
            bail!("A reference's field is a nonempty string, such as \"spec.serviceName\"");
        }
        host.cluster.refer([Reference {
            from: source.to_owned(),
            to: target.to_owned(),
            attribute: field.to_owned(),
        }]);
        Ok(NoneType)
    }

    /// Relates the resource `source` to `target` with a relationship of `kind`, such as `contains`. A reference is
    /// [`refer`](#refer)'s.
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
        } else if kind == "references" {
            bail!("A reference names the field that makes it: use refer(source, target, field)");
        }
        known(host.cluster, source)?;
        known(host.cluster, target)?;
        let mut related = relationship(kind, source, target);
        let id = related["id"].as_str().unwrap_or_default().to_owned();
        if host.cluster.taken(&id) {
            bail!("{source:?} is already related to {target:?} by {kind:?}, or an item is named {id:?}");
        }
        related["confidence"] = json!(projections_extractor_starlark::DERIVED);
        related["evidence"] = json!([evidence]);
        host.cluster.relationships.push(related);
        Ok(NoneType)
    }

    /// Reports `message` as one of the extraction's warnings, at the resource `at` names (where its manifest declares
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
            Some(id) => known(host.cluster, id)?.entity["evidence"][0].clone(),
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
