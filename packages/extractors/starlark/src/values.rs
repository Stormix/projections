//! The values a script composes: a stage, named, that runs a script function or is one of the built-in's own; and a
//! pipeline of them, with `before`, `after`, `replace` and `without` as the SDKs have them.

use crate::convert::literal_to_starlark;
use allocative::Allocative;
use anyhow::{Result, anyhow, bail};
use projections_extractor_sdk::pipeline::{self, Plain};
use starlark::any::ProvidesStaticType;
use starlark::coerce::Coerce;
use starlark::environment::{GlobalsBuilder, Methods, MethodsBuilder};
use starlark::starlark_module;
use starlark::values::tuple::UnpackTuple;
use starlark::values::{Freeze, Heap, NoSerialize, StarlarkPagablePanic, StarlarkValue, Trace, Value, ValueLike, starlark_value};
use starlark::{starlark_complex_value, starlark_simple_value};
use std::fmt::{self, Display};

/// One of the built-in's own stages, as its factory made it: the stage's name and the options the factory took, as
/// JSON. The extractor makes the stage itself from them when the pipeline runs.
#[derive(Debug, Clone, ProvidesStaticType, NoSerialize, Allocative, StarlarkPagablePanic)]
pub struct BuiltinStage {
    #[allocative(skip)]
    pub options: serde_json::Value,
}

starlark_simple_value!(BuiltinStage);

impl Display for BuiltinStage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "builtin")
    }
}

#[starlark_value(type = "builtin_stage")]
impl<'v> StarlarkValue<'v> for BuiltinStage {}

/// A named stage: `run` is the script's function it calls with the stage's context, or a [`BuiltinStage`].
#[derive(Clone, Debug, Coerce, Trace, Freeze, ProvidesStaticType, NoSerialize, Allocative, StarlarkPagablePanic)]
#[repr(C)]
pub struct StageGen<V> {
    pub name: String,
    pub run: V,
}

starlark_complex_value!(pub Stage);

impl<V> Display for StageGen<V> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "stage({:?})", self.name)
    }
}

#[starlark_value(type = "stage")]
impl<'v, V: ValueLike<'v>> StarlarkValue<'v> for StageGen<V>
where
    Self: ProvidesStaticType<'v>,
{
    fn get_attr(&self, attribute: &str, heap: Heap<'v>) -> Option<Value<'v>> {
        (attribute == "name").then(|| heap.alloc(self.name.as_str()))
    }

    fn dir_attr(&self) -> Vec<String> {
        vec!["name".to_owned()]
    }
}

/// The stages of a pipeline, in the order they run: each a [`Stage`].
#[derive(Clone, Debug, Coerce, Trace, Freeze, ProvidesStaticType, NoSerialize, Allocative, StarlarkPagablePanic)]
#[repr(C)]
pub struct PipelineGen<V> {
    pub stages: Vec<V>,
}

starlark_complex_value!(pub Pipeline);

impl<'v, V: ValueLike<'v>> Display for PipelineGen<V> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "pipeline({})", self.names().join(", "))
    }
}

impl<'v, V: ValueLike<'v>> PipelineGen<V> {
    /// Its stages' names, in order.
    pub fn names(&self) -> Vec<String> {
        self.stages.iter().filter_map(|stage| stage_name(stage.to_value())).collect()
    }
}

starlark::methods_static!(PIPELINE_METHODS = pipeline_methods);

#[starlark_value(type = "pipeline")]
impl<'v, V: ValueLike<'v>> StarlarkValue<'v> for PipelineGen<V>
where
    Self: ProvidesStaticType<'v>,
{
    fn get_methods() -> Option<&'static Methods> {
        Some(PIPELINE_METHODS.methods())
    }
}

/// The name of the stage `value`, when it's one.
pub fn stage_name(value: Value<'_>) -> Option<String> {
    Stage::from_value(value).map(|stage| stage.name.clone())
}

/// A stage named `name` that runs `run`, checking the name.
fn new_stage<'v>(heap: Heap<'v>, name: &str, run: Value<'v>) -> Result<Value<'v>> {
    if name.is_empty() || name.contains('\0') {
        bail!("A stage's name is a nonempty string without NULs, such as \"acme/house-rules\"");
    }
    Ok(heap.alloc(StageGen {
        name: name.to_owned(),
        run,
    }))
}

/// The built-in's own stage `name`, made with `options` (its factory's arguments, as JSON).
pub fn builtin_stage<'v>(heap: Heap<'v>, name: &str, options: serde_json::Value) -> Value<'v> {
    let run = heap.alloc(BuiltinStage { options });
    heap.alloc(StageGen {
        name: name.to_owned(),
        run,
    })
}

/// A pipeline of `stages`, in order.
pub fn new_pipeline<'v>(heap: Heap<'v>, stages: Vec<Value<'v>>) -> Value<'v> {
    heap.alloc(PipelineGen { stages })
}

/// `stages` as stages, failing on any value that isn't one.
fn checked<'v>(stages: &[Value<'v>]) -> Result<Vec<Value<'v>>> {
    for value in stages {
        if Stage::from_value(*value).is_none() {
            bail!(
                "Expected a stage, made with stage(name, run) or one of the extractor's stage factories, but got {} ({})",
                value.to_repr(),
                value.get_type()
            );
        }
    }
    Ok(stages.to_vec())
}

/// `this` recomposed by `edit`, which the SDK's own pipeline does on stand-ins of the same names, so a script's
/// pipeline fails, in the SDK's words, exactly where a Rust or TypeScript one would: on a name it lacks, or a name it
/// would have twice. `added` are the stages `edit` brings in.
fn recompose<'v>(
    heap: Heap<'v>,
    this: &PipelineGen<Value<'v>>,
    added: &[Value<'v>],
    edit: impl FnOnce(pipeline::Pipeline<Plain<()>>, Vec<pipeline::Stage<Plain<()>>>) -> pipeline::Pipeline<Plain<()>>,
) -> Result<Value<'v>> {
    let added = checked(added)?;
    let stand_in = |value: &Value<'v>| pipeline::Stage::<Plain<()>>::new(&stage_name(*value).unwrap_or_default(), |_| Ok(()));
    let before = pipeline::Pipeline::from(this.stages.iter().map(stand_in).collect::<Vec<_>>());
    let after = edit(before, added.iter().map(stand_in).collect());
    after.check()?;
    let stages = after
        .names()
        .into_iter()
        .map(|name| {
            this.stages
                .iter()
                .chain(added.iter())
                .rev()
                .find(|stage| stage_name(**stage).as_deref() == Some(name))
                .copied()
                .ok_or_else(|| anyhow!("no stage is named {name}"))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(new_pipeline(heap, stages))
}

/// The pipeline `this`, as its methods take it.
fn unpack<'v>(this: Value<'v>) -> Result<&'v PipelineGen<Value<'v>>> {
    Pipeline::from_value(this).ok_or_else(|| anyhow!("Expected a pipeline"))
}

#[starlark_module]
fn pipeline_methods(builder: &mut MethodsBuilder) {
    /// These stages with `stages` inserted before the one named `name`.
    fn before<'v>(
        this: Value<'v>,
        name: &str,
        #[starlark(args)] stages: UnpackTuple<Value<'v>>,
        heap: Heap<'v>,
    ) -> anyhow::Result<Value<'v>> {
        recompose(heap, unpack(this)?, &stages.items, |pipeline, added| pipeline.before(name, added))
    }

    /// These stages with `stages` inserted after the one named `name`.
    fn after<'v>(
        this: Value<'v>,
        name: &str,
        #[starlark(args)] stages: UnpackTuple<Value<'v>>,
        heap: Heap<'v>,
    ) -> anyhow::Result<Value<'v>> {
        recompose(heap, unpack(this)?, &stages.items, |pipeline, added| pipeline.after(name, added))
    }

    /// These stages with the one named `name` replaced by `stage`.
    fn replace<'v>(this: Value<'v>, name: &str, stage: Value<'v>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        recompose(heap, unpack(this)?, &[stage], |pipeline, mut added| {
            pipeline.replace(name, added.remove(0))
        })
    }

    /// These stages without the one named `name`.
    fn without<'v>(this: Value<'v>, name: &str, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        recompose(heap, unpack(this)?, &[], |pipeline, _| pipeline.without(name))
    }

    /// The stages' names, in the order they run.
    fn names<'v>(this: Value<'v>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        let names = serde_json::json!(unpack(this)?.names());
        Ok(literal_to_starlark(heap, &names))
    }
}

/// `@projections/sdk/extractor`'s globals: `stage`.
#[starlark_module]
pub(crate) fn sdk_globals(builder: &mut GlobalsBuilder) {
    /// A stage named `name` (a stable, namespaced string, such as `"acme/house-rules"`) that calls `run` with the
    /// stage's context.
    fn stage<'v>(name: &str, run: Value<'v>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        if run.get_type() != "function" {
            bail!(
                "stage({name:?}, run) takes a function that receives the stage's context, but got {}",
                run.get_type()
            );
        }
        new_stage(heap, name, run)
    }
}
