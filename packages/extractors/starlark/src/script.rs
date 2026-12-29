//! Running a script: loading it with only the bundled modules, calling its `pipeline(options, inputs)`, and then
//! running each stage it adds over the extractor's state, under one execution budget.

use crate::constants::{
    BINDING, COMPOSITION, DERIVED, ENTRY, EVIDENCE_KIND, MAX_CALL_DEPTH, MAX_TICKS, MODULE_PREFIX, SDK_MODULE, VERSION_SEPARATOR,
};
use crate::convert::literal_to_starlark;
use crate::failure::{Code, failure, located};
use crate::values::{BuiltinStage, Pipeline, Stage, sdk_globals};
use anyhow::{Result, anyhow};
use projections_extractor_sdk::Diagnostic;
use serde_json::{Value as Json, json};
use starlark::any::AnyLifetime;
use starlark::environment::{FrozenModule, Globals, GlobalsBuilder, LibraryExtension, Module};
use starlark::eval::{Evaluator, FileLoader};
use starlark::syntax::{AstModule, Dialect, DialectTypes};
use starlark::values::{AllocValue, OwnedFrozenValue, ValueLike};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

/// A script, and the path it's read from, which its errors and the evidence it writes name.
pub struct Script {
    pub path: String,
    pub source: String,
}

/// What an extractor offers scripts: the module they load, which exports one name, and its members.
pub struct Binding {
    /// The built-in extractor, which errors name.
    pub extractor: &'static str,
    /// The module a script loads, such as `@projections/openapi`.
    pub module: &'static str,
    /// The name it exports, such as `openapi`.
    pub symbol: &'static str,
    /// The major version of its script surface: a script that names another fails before it runs.
    pub version: u32,
    /// Its members: the stage names, the stage factories and `defaults`.
    pub members: fn(&mut GlobalsBuilder),
}

/// One stage of a script's pipeline, ready for the extractor to make: one of its own, by name with the options its
/// factory took, or the script's.
pub enum Composed {
    Builtin { name: String, options: Json },
    Script { name: String, run: OwnedFrozenValue },
}

impl Composed {
    /// The stage's name.
    pub fn name(&self) -> &str {
        match self {
            Composed::Builtin { name, .. } | Composed::Script { name, .. } => name,
        }
    }
}

/// What a script's run shares across its stages: its path, the budget it has left and the warnings its stages
/// reported.
pub struct Runtime {
    path: String,
    ticks: Cell<u64>,
    warnings: RefCell<Vec<Diagnostic>>,
}

/// The dialect scripts are written in: standard Starlark, with type annotations and keyword-only arguments, and no
/// reexported loads.
fn dialect() -> Dialect {
    Dialect {
        enable_types: DialectTypes::Enable,
        enable_keyword_only_arguments: true,
        enable_load_reexport: false,
        ..Dialect::Standard
    }
}

/// The globals every script has: the standard library, and `struct`, `json` and `set`, which read and write only
/// values. No `print`, no clock, no randomness, no files.
fn globals() -> Globals {
    GlobalsBuilder::extended_by(&[LibraryExtension::StructType, LibraryExtension::Json, LibraryExtension::SetType]).build()
}

/// A bundled module: `source`, evaluated with `members` as the namespace [`BINDING`].
fn bundled(source: &str, members: impl FnOnce(&mut GlobalsBuilder)) -> Result<FrozenModule> {
    let mut builder = GlobalsBuilder::new();
    builder.namespace(BINDING, members);
    let globals = builder.build();
    let ast = AstModule::parse("<bundled>", source.to_owned(), &Dialect::Standard).map_err(|error| anyhow!("{error}"))?;
    Module::with_temp_heap(|module| {
        Evaluator::new(&module)
            .eval_module(ast, &globals)
            .map_err(|error| anyhow!("{error}"))?;
        module.freeze().map_err(|error| anyhow!("{error:?}"))
    })
}

/// Resolves a script's `load`s: the SDK's module and the extractor's, nothing else.
struct Loader<'b> {
    binding: &'b Binding,
    sdk: FrozenModule,
    extractor: FrozenModule,
    /// That a load failed, so its error is a load failure, not a runtime one.
    failed: Cell<bool>,
}

impl FileLoader for Loader<'_> {
    fn load(&self, path: &str) -> starlark::Result<FrozenModule> {
        self.resolve(path).map_err(|error| {
            self.failed.set(true);
            starlark::Error::new_other(error)
        })
    }
}

impl Loader<'_> {
    fn resolve(&self, path: &str) -> Result<FrozenModule> {
        if path == SDK_MODULE {
            return Ok(self.sdk.clone());
        }
        let binding = self.binding;
        let Some(rest) = path.strip_prefix(binding.module) else {
            return Err(self.unknown(path));
        };
        if rest.is_empty() {
            return Ok(self.extractor.clone());
        }
        let Some(version) = rest.strip_prefix(VERSION_SEPARATOR) else {
            return Err(self.unknown(path));
        };
        if version == binding.version.to_string() {
            Ok(self.extractor.clone())
        } else {
            Err(anyhow!(
                "The script was written for version {version} of {} ({path}), but this CLI's {} offers version {}: update the script, or load {} for the bundled one",
                binding.module,
                binding.extractor,
                binding.version,
                binding.module
            ))
        }
    }

    fn unknown(&self, path: &str) -> anyhow::Error {
        let bundled = if path.starts_with(MODULE_PREFIX) {
            "isn't bundled"
        } else {
            "isn't a bundled module: a script reads no files"
        };
        anyhow!(
            "{path} {bundled}. A script for {} loads {} and {SDK_MODULE}",
            self.binding.extractor,
            self.binding.module
        )
    }
}

impl Runtime {
    /// Sets `eval`'s limits to what the run has left.
    fn limit(&self, eval: &mut Evaluator) -> Result<()> {
        let left = self.ticks.get();
        if left == 0 {
            return Err(anyhow!("Execution duration limit of {MAX_TICKS} ticks has been exceeded"));
        }
        eval.set_max_tick_count(left)?;
        eval.set_max_callstack_size(MAX_CALL_DEPTH)?;
        Ok(())
    }

    /// Takes what `eval` spent from the budget.
    fn spend(&self, eval: &Evaluator) {
        self.ticks.set(self.ticks.get().saturating_sub(eval.get_total_tick_count()));
    }

    /// The script's path.
    pub fn path(&self) -> &str {
        &self.path
    }

    /// Runs the script's stage `name`, its function `run`, with the context `handle`, while `host` (the extractor's
    /// state, behind its handle's methods) is the evaluator's `extra_mut`.
    pub fn run_stage<'e, H>(&self, name: &str, run: &OwnedFrozenValue, handle: H, host: &mut dyn AnyLifetime<'e>) -> Result<()>
    where
        H: for<'v> AllocValue<'v>,
    {
        Module::with_temp_heap(|module| {
            let mut eval = Evaluator::new(&module);
            self.limit(&mut eval)?;
            eval.extra_mut = Some(host);
            let context = module.heap().alloc(handle);
            let function = module.heap().access_owned_frozen_value(run);
            let result = eval.eval_function(function, &[context], &[]);
            self.spend(&eval);
            result
                .map(|_| ())
                .map_err(|error| failure(&error, &self.path, Some(name), Code::Runtime))
        })
    }

    /// Reports `warning`, one of the extraction's.
    pub fn warn(&self, warning: Diagnostic) {
        self.warnings.borrow_mut().push(warning);
    }

    /// The warnings the script's stages reported, in order, taking them.
    pub fn take_warnings(&self) -> Vec<Diagnostic> {
        std::mem::take(&mut self.warnings.borrow_mut())
    }

    /// The evidence of the script's line `eval` is running a native method from: the call in the script that made it.
    pub fn evidence(&self, eval: &Evaluator) -> Json {
        let mut evidence = json!({"kind": EVIDENCE_KIND, "source": self.path});
        let at = (0..eval.call_stack_count())
            .filter_map(|n| eval.call_stack_nth_location(n))
            .find(|span| span.filename() == self.path);
        if let Some(span) = at {
            let begin = span.resolve_span().begin;
            evidence["location"] = json!({"line": begin.line + 1, "column": begin.column + 1});
        }
        evidence
    }

    /// The confidence of an item a script adds unless it says otherwise.
    pub fn derived(&self) -> &'static str {
        DERIVED
    }
}

/// The pipeline `script` composes for the extractor `binding` offers it from: its stages in order, and what runs them
/// share. `options` are the extractor's own, as it read them, and `inputs` the definition's, both as the script's
/// `pipeline(options, inputs)` receives them.
pub fn compose(script: &Script, binding: &Binding, options: &Json, inputs: &Json) -> Result<(Vec<Composed>, Rc<Runtime>)> {
    let path = script.path.as_str();
    let runtime = Rc::new(Runtime {
        path: path.to_owned(),
        ticks: Cell::new(MAX_TICKS),
        warnings: RefCell::new(Vec::new()),
    });
    let ast = AstModule::parse(path, script.source.clone(), &dialect()).map_err(|error| failure(&error, path, None, Code::Syntax))?;
    let loader = Loader {
        binding,
        sdk: bundled(&format!("stage = {BINDING}.stage"), sdk_globals)?,
        extractor: bundled(&format!("{} = {BINDING}", binding.symbol), binding.members)?,
        failed: Cell::new(false),
    };
    let globals = globals();
    let frozen = Module::with_temp_heap(|module| -> Result<FrozenModule> {
        {
            let mut eval = Evaluator::new(&module);
            runtime.limit(&mut eval)?;
            eval.set_loader(&loader);
            eval.enable_static_typechecking(true);
            let loaded = eval.eval_module(ast, &globals);
            runtime.spend(&eval);
            loaded.map_err(|error| {
                let code = if loader.failed.get() { Code::Load } else { Code::Runtime };
                failure(&error, path, None, code)
            })?;
        }
        let entry = module.get(ENTRY).ok_or_else(|| {
            located(
                format!("The script defines no {ENTRY}(options, inputs) function, which returns the extractor's pipeline: start from {}.defaults(options)", binding.symbol),
                path,
                None,
                Code::Pipeline,
            )
        })?;
        let heap = module.heap();
        let arguments = [literal_to_starlark(heap, options), literal_to_starlark(heap, inputs)];
        let mut eval = Evaluator::new(&module);
        runtime.limit(&mut eval)?;
        let composed = eval.eval_function(entry, &arguments, &[]);
        runtime.spend(&eval);
        let composed = composed.map_err(|error| failure(&error, path, None, Code::Pipeline))?;
        if Pipeline::from_value(composed).is_none() {
            return Err(located(
                format!(
                    "{ENTRY}(options, inputs) returned {} ({}), not a pipeline: return {}.defaults(options), or it with stages before, after or in place of its own",
                    composed.to_repr(),
                    composed.get_type(),
                    binding.symbol
                ),
                path,
                None,
                Code::Pipeline,
            ));
        }
        drop(eval);
        module.set(COMPOSITION, composed);
        module
            .freeze()
            .map_err(|error| anyhow!("The script's pipeline can't be kept: {error:?}"))
    })?;
    let composition = frozen.get(COMPOSITION)?;
    let pipeline = Pipeline::from_value(composition.value()).ok_or_else(|| anyhow!("Expected a pipeline"))?;
    let stages = pipeline
        .stages
        .iter()
        .map(|value| {
            let stage = Stage::from_value(*value).ok_or_else(|| anyhow!("Expected a stage"))?;
            let name = stage.name.clone();
            Ok(match stage.run.downcast_ref::<BuiltinStage>() {
                Some(builtin) => Composed::Builtin {
                    name,
                    options: builtin.options.clone(),
                },
                None => {
                    let run = stage.run.unpack_frozen().ok_or_else(|| anyhow!("Expected a frozen stage"))?;
                    Composed::Script {
                        name,
                        run: composition.map(|_| run),
                    }
                }
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((stages, runtime))
}
