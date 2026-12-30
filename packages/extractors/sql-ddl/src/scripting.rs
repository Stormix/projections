//! The `sql-schema` built-in's Starlark scripts (**experimental**, decision 0100): the module a script loads,
//! `@projections/sql`, and the context its stages get over the [`crate::Database`]. With the `scripts` feature.
//!
//! The module exports `sql`: the stage names (`sql.APPLY` is [`STAGE_APPLY`], and so on), a factory for each stage
//! (`sql.files(migrations = ["db/migrations"])`) and `sql.defaults(options)`, the built-in's pipeline. A script's stage
//! gets a context that reads the schema the apply stage built as plain dicts and lists (copies), and writes to it as a
//! Rust stage after [`STAGE_APPLY`] does: a table's or column's values, and the tables left out. The tables stage
//! draws what the schema holds when it runs, so a stage after it can read the schema but no longer change it.

use crate::model::shown_type;
use crate::pipeline::{
    Pipeline, STAGE_APPLY, STAGE_DIALECT, STAGE_FILES, STAGE_TABLES, STAGE_TYPES, Stage, apply_stage, dialect_stage, files, tables,
    types_stage,
};
use crate::schema::{Column, Origin, Schema, Table, clear_replay_data, same};
use crate::{Apply, Dialect, Options, extract, options};
use anyhow::{Result, anyhow, bail};
use projections_extractor_sdk::{Context, Diagnostic};
use projections_extractor_starlark::{
    Binding, Composed, Runtime, builtin_stage, compose, new_pipeline, parsed, to_data, to_json, to_starlark,
};
use serde_json::{Map, Value as Json, json};
use starlark::any::ProvidesStaticType;
use starlark::environment::{GlobalsBuilder, Methods, MethodsBuilder};
use starlark::eval::Evaluator;
use starlark::values::list::{AllocList, UnpackList};
use starlark::values::none::{NoneOr, NoneType};
use starlark::values::{Heap, NoSerialize, StarlarkPagablePanic, StarlarkValue, Value, starlark_value};
use starlark::{starlark_module, starlark_simple_value};
use std::fmt::{self, Display};
use std::rc::Rc;

pub use projections_extractor_starlark::Script;

/// The module a script loads.
pub const SCRIPT_MODULE: &str = "@projections/sql";

/// The major version of the script surface: the module's names, the context's methods and the stage names. It's `0`
/// while scripts are experimental, so any release may change it.
pub const SCRIPT_VERSION: u32 = 0;

/// What `sql-schema` offers scripts.
pub const BINDING: Binding = Binding {
    extractor: crate::EXTRACTOR,
    module: SCRIPT_MODULE,
    symbol: "sql",
    version: SCRIPT_VERSION,
    members: sql_module,
};

/// The values of a table the tables stage writes itself, after a stage's: a script setting one would be overwritten.
const TABLE_DRAWN: [&str; 2] = ["namespace", "options"];

/// The values of a column the tables stage writes from what the SQL declares: a script setting one would misstate it.
const COLUMN_DRAWN: [&str; 10] = [
    "table",
    "type",
    "nullable",
    "primaryKey",
    "hasDefault",
    "default",
    "autoIncrement",
    "identity",
    "generated",
    "stored",
];

/// The extraction `script` composes, of the SQL the definition selects at the revision `cx` examines: as [`extract`]
/// gives it, with the pipeline the script's `pipeline(options, inputs)` returns, and the warnings its stages reported.
pub fn collect_script(cx: &Context, script: &Script) -> Result<Json> {
    // A script is repository code: however the extractor is invoked, it runs only when the run is trusted.
    cx.require_trust()?;
    let definition = cx.definition();
    let options = options(definition)?;
    let inputs = crate::options::script_inputs(definition);
    let (stages, runtime) = compose(script, &BINDING, &options_json(&options), &inputs)?;
    // A stage after the tables stage reads a schema already drawn: what it changed would be lost.
    let mut drawn = false;
    let mut made_stages = Vec::with_capacity(stages.len());
    for stage in stages {
        let is_tables = matches!(&stage, Composed::Builtin { name, .. } if name == STAGE_TABLES);
        made_stages.push(made(stage, &runtime, drawn)?);
        drawn |= is_tables;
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
    json!({
        "schema": options.schema,
        "migrations": options.migrations,
        "layout": options.layout.map(crate::Layout::name),
        "dialect": options.dialect.map(crate::Dialect::name),
        "exclude": options.exclude,
        "types": options.types,
    })
}

/// The stage `composed` names: one of the built-in's own, made by its factory, or the script's, run over the context.
/// `drawn` says whether the tables stage runs before it.
fn made(composed: Composed, runtime: &Rc<Runtime>, drawn: bool) -> Result<Stage> {
    match composed {
        Composed::Builtin { name, options } => builtin(&name, &options),
        Composed::Script { name, run } => {
            let runtime = Rc::clone(runtime);
            let stage = name.clone();
            Ok(Stage::new(&name, move |database| {
                let mut host = Host {
                    dialect: database.dialect,
                    schema: &mut database.schema,
                    runtime: &runtime,
                    stage: &stage,
                    drawn,
                };
                runtime.run_stage(&stage, &run, DatabaseContext, &mut host)
            }))
        }
    }
}

/// The built-in's own stage `name`, made by its factory from `given`, its part of the options.
fn builtin(name: &str, given: &Json) -> Result<Stage> {
    let options = crate::options::stage_options(given)?;
    Ok(match name {
        STAGE_FILES => files(options.schema, options.migrations, options.layout),
        STAGE_DIALECT => dialect_stage(options.dialect),
        STAGE_APPLY => apply_stage(options.exclude, Apply::default()),
        STAGE_TYPES => types_stage(options.types),
        STAGE_TABLES => tables(),
        _ => bail!("sql-schema has no stage named {name}"),
    })
}

/// The built-in's stage `name` with `given`, its part of the options, checked as the inputs of the same names are, so
/// a factory given what the definition couldn't hold fails at the script's line.
fn checked<'v>(heap: Heap<'v>, name: &str, given: Json) -> anyhow::Result<Value<'v>> {
    crate::options::stage_options(&given).map_err(|error| anyhow!("{name}'s arguments: {error:#}"))?;
    Ok(builtin_stage(heap, name, given))
}

/// The members of `sql`: the stage names, a factory for each stage, and `defaults`.
#[starlark_module]
fn sql_module(builder: &mut GlobalsBuilder) {
    const FILES: &str = STAGE_FILES;
    const DIALECT: &str = STAGE_DIALECT;
    const APPLY: &str = STAGE_APPLY;
    const TYPES: &str = STAGE_TYPES;
    const TABLES: &str = STAGE_TABLES;
    /// The major version of the script surface this CLI offers.
    const VERSION: i32 = SCRIPT_VERSION as i32;

    /// The built-in's pipeline: its stages in order, each given its part of `options` (the `options` a script's
    /// `pipeline` receives).
    fn defaults<'v>(options: Value<'v>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        let options = to_json(options, "options")?;
        let part = |names: &[&str]| -> Json { names.iter().map(|name| ((*name).to_owned(), options[*name].clone())).collect() };
        let stages = vec![
            checked(heap, STAGE_FILES, part(&["schema", "migrations", "layout"]))?,
            checked(heap, STAGE_DIALECT, part(&["dialect"]))?,
            checked(heap, STAGE_APPLY, part(&["exclude"]))?,
            checked(heap, STAGE_TYPES, part(&["types"]))?,
            builtin_stage(heap, STAGE_TABLES, json!({})),
        ];
        Ok(new_pipeline(heap, stages))
    }

    /// The files stage: the schema files and migrations `schema` and `migrations` name (paths or globs), or those
    /// discovered, the migrations ordered by `layout` or the layout their files show.
    fn files<'v>(
        #[starlark(require = named, default = NoneOr::None)] schema: NoneOr<UnpackList<String>>,
        #[starlark(require = named, default = NoneOr::None)] migrations: NoneOr<UnpackList<String>>,
        #[starlark(require = named, default = NoneOr::None)] layout: NoneOr<&str>,
        heap: Heap<'v>,
    ) -> anyhow::Result<Value<'v>> {
        let given = json!({
            "schema": schema.into_option().map(|list| list.items),
            "migrations": migrations.into_option().map(|list| list.items),
            "layout": layout.into_option(),
        });
        checked(heap, STAGE_FILES, given)
    }

    /// The dialect stage: `name` (`postgresql`, `mysql`, `sqlite`, `sqlserver` or `oracle`), else one already chosen,
    /// else the one the files' syntax shows.
    fn dialect<'v>(#[starlark(require = named, default = NoneOr::None)] name: NoneOr<&str>, heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        checked(heap, STAGE_DIALECT, json!({"dialect": name.into_option()}))
    }

    /// The apply stage: each statement applied, without the tables the globs `exclude` names, nor the migration tools'
    /// bookkeeping tables.
    fn apply<'v>(
        #[starlark(require = named, default = UnpackList::default())] exclude: UnpackList<String>,
        heap: Heap<'v>,
    ) -> anyhow::Result<Value<'v>> {
        checked(heap, STAGE_APPLY, json!({"exclude": exclude.items}))
    }

    /// The types stage: reports the columns of types the dialect doesn't have, no statement declares and `names`
    /// doesn't list.
    fn types<'v>(
        #[starlark(require = named, default = UnpackList::default())] names: UnpackList<String>,
        heap: Heap<'v>,
    ) -> anyhow::Result<Value<'v>> {
        checked(heap, STAGE_TYPES, json!({"types": names.items}))
    }

    /// The tables stage: draws the tables, views and enums the schema holds.
    fn tables<'v>(heap: Heap<'v>) -> anyhow::Result<Value<'v>> {
        Ok(builtin_stage(heap, STAGE_TABLES, json!({})))
    }
}

/// What a script's stage reads and changes through its context: the [`crate::Database`]'s schema and dialect, whether
/// the schema is drawn yet, and the run it's part of. The evaluator holds it while the stage runs, and the context's
/// methods reach it there.
#[derive(ProvidesStaticType)]
struct Host<'a> {
    schema: &'a mut Schema,
    dialect: Option<Dialect>,
    runtime: &'a Runtime,
    stage: &'a str,
    drawn: bool,
}

/// The context a script's stage function receives: its methods read and change the schema the stage runs over.
#[derive(Debug, ProvidesStaticType, NoSerialize, allocative::Allocative, StarlarkPagablePanic)]
struct DatabaseContext;

starlark_simple_value!(DatabaseContext);

impl Display for DatabaseContext {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "sql.context")
    }
}

#[starlark_value(type = "sql.context")]
impl<'v> StarlarkValue<'v> for DatabaseContext {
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

/// The host, for a method that changes the schema: one that runs after the tables stage would change nothing drawn.
fn writable<'a, 'e>(eval: &'a mut Evaluator<'_, '_, 'e>, method: &str) -> anyhow::Result<&'a mut Host<'e>> {
    let host = host(eval)?;
    if host.drawn {
        bail!("{method} changes the schema, which {STAGE_TABLES} has drawn already: put this stage before it, such as after {STAGE_APPLY}");
    }
    Ok(host)
}

/// The table or view `name`, or a failure saying the schema has none so named.
fn known<'s>(schema: &'s Schema, name: &str) -> anyhow::Result<&'s Table> {
    schema
        .table(name)
        .ok_or_else(|| anyhow!("The schema has no table or view named {name:?}"))
}

/// The column `name` of `table`, or a failure saying it has none so named.
fn known_column<'t>(table: &'t Table, name: &str) -> anyhow::Result<&'t Column> {
    table
        .column(name)
        .ok_or_else(|| anyhow!("{} has no column named {name:?}", table.name))
}

/// `origin` as a script reads it.
fn located(origin: &Origin) -> Json {
    json!({"source": origin.source, "line": origin.line})
}

/// A table or view as a script reads it (a copy): its name, whether it's a view, where it's declared, the comments
/// above it, its columns, keys, indexes and checks, and its `data`, the values the tables stage draws it with. A
/// column has its type as the tables stage shows it, and its `options`, the values it's drawn with beside those.
fn readable(schema: &Schema, table: &Table) -> Json {
    let enums: Vec<&str> = schema.enums.iter().map(|item| item.name.as_str()).collect();
    let columns: Vec<Json> = table
        .columns
        .iter()
        .map(|column| {
            json!({
                "name": column.name,
                "type": shown_type(&column.data_type, &enums),
                "nullable": column.nullable,
                "primaryKey": column.primary_key,
                "default": column.default.as_ref().map(|default| &default.text),
                "comments": column.comments,
                "origin": located(&column.origin),
            })
        })
        .collect();
    let constraints: Vec<Json> = table
        .constraints
        .iter()
        .map(|item| json!({"kind": item.kind, "name": item.name, "columns": item.columns, "origin": located(&item.origin)}))
        .collect();
    // Names, comments and types are literal; the values the tables stage draws are already in the form data holds.
    let mut view = parsed(&json!({
        "name": table.name,
        "view": table.view,
        "comments": table.comments,
        "settings": table.settings,
        "origin": located(&table.origin),
        "columns": columns,
        "constraints": constraints,
    }));
    let mut data = table.data.clone();
    clear_replay_data(&mut data);
    view["data"] = Json::Object(data);
    for (at, column) in table.columns.iter().enumerate() {
        view["columns"][at]["options"] = Json::Object(column.options.clone());
    }
    view
}

/// A foreign key as a script reads it (a copy).
fn readable_key(key: &crate::ForeignKey) -> Json {
    let mut view = parsed(&json!({
        "name": key.name,
        "from": key.from,
        "to": key.to,
        "columns": key.columns,
        "references": key.references,
        "onDelete": key.on_delete,
        "onUpdate": key.on_update,
        "origin": located(&key.origin),
    }));
    view["data"] = Json::Object(key.data.clone());
    view
}

#[starlark_module]
fn context_methods(builder: &mut MethodsBuilder) {
    /// The dialect the schema is read in (`postgresql`, `mysql`, `sqlite`, `sqlserver` or `oracle`), or `None` before
    /// the dialect stage chooses it.
    fn dialect<'v>(#[starlark(this)] _this: Value<'v>, eval: &mut Evaluator<'v, '_, '_>) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let name = host.dialect.map(Dialect::name);
        Ok(to_starlark(heap, &parsed(&json!(name))))
    }

    /// The tables and views the schema holds, in the order they were created, as dicts (copies).
    fn tables<'v>(#[starlark(this)] _this: Value<'v>, eval: &mut Evaluator<'v, '_, '_>) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let schema = &*host.schema;
        let tables: Vec<Value<'v>> = schema
            .tables
            .iter()
            .map(|table| to_starlark(heap, &readable(schema, table)))
            .collect();
        Ok(heap.alloc(AllocList(tables)))
    }

    /// The table or view `name`, as a dict (a copy), or `None`.
    fn table<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] name: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let schema = &*host.schema;
        let table = schema.table(name).map_or(Json::Null, |table| readable(schema, table));
        Ok(to_starlark(heap, &table))
    }

    /// The foreign keys the schema holds, in the order they were declared, as dicts (copies).
    fn foreign_keys<'v>(#[starlark(this)] _this: Value<'v>, eval: &mut Evaluator<'v, '_, '_>) -> anyhow::Result<Value<'v>> {
        let heap = eval.heap();
        let host = host(eval)?;
        let keys: Vec<Value<'v>> = host
            .schema
            .foreign_keys
            .iter()
            .map(|key| to_starlark(heap, &readable_key(key)))
            .collect();
        Ok(heap.alloc(AllocList(keys)))
    }

    /// Sets the value `name` of the table `table` (its `data[name]`), or with `column`, of that column (its
    /// `options[name]`): a string, number, bool or `None`. The values the tables stage draws from the SQL itself, such
    /// as a column's `type`, aren't a script's to set.
    fn value<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] table: &str,
        #[starlark(require = pos)] name: &str,
        #[starlark(require = pos)] value: Value<'v>,
        #[starlark(require = named, default = NoneOr::None)] column: NoneOr<&str>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let value = to_data(value, "a value")?;
        if value.is_array() || value.is_object() {
            bail!("A table's or column's value is a string, number, bool or None, not a list or dict");
        } else if name.is_empty() {
            bail!("A value's name is a nonempty string, such as \"owner\"");
        }
        let column = column.into_option();
        let drawn: &[&str] = if column.is_some() { &COLUMN_DRAWN } else { &TABLE_DRAWN };
        if drawn.contains(&name) {
            bail!("{name:?} is a value the tables stage draws from the SQL: name the script's own, such as \"owner\"");
        }
        let host = writable(eval, "value")?;
        let found = host
            .schema
            .table_mut(table)
            .ok_or_else(|| anyhow!("The schema has no table or view named {table:?}"))?;
        let values: &mut Map<String, Json> = match column {
            Some(column) => {
                let named = found.name.clone();
                &mut found
                    .column_mut(column)
                    .ok_or_else(|| anyhow!("{named} has no column named {column:?}"))?
                    .options
            }
            None => &mut found.data,
        };
        values.insert(name.to_owned(), value);
        Ok(NoneType)
    }

    /// Leaves out the table or view `table`, and every foreign key from or to it.
    fn remove<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] table: &str,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let host = writable(eval, "remove")?;
        let schema = &mut *host.schema;
        let at = schema
            .find(table)
            .ok_or_else(|| anyhow!("The schema has no table or view named {table:?}"))?;
        let name = schema.tables.remove(at).name;
        let case_insensitive = schema.case_insensitive;
        schema
            .foreign_keys
            .retain(|key| !same(&key.from, &name, case_insensitive) && !same(&key.to, &name, case_insensitive));
        Ok(NoneType)
    }

    /// Reports `message` as one of the extraction's warnings: at the table `table` names (where it's created), or its
    /// column `column` names, or else at the script's line.
    fn warn<'v>(
        #[starlark(this)] _this: Value<'v>,
        #[starlark(require = pos)] message: &str,
        #[starlark(require = named, default = NoneOr::None)] table: NoneOr<&str>,
        #[starlark(require = named, default = NoneOr::None)] column: NoneOr<&str>,
        eval: &mut Evaluator<'v, '_, '_>,
    ) -> anyhow::Result<NoneType> {
        let runtime = host(eval)?.runtime;
        let evidence = runtime.evidence(eval);
        let host = host(eval)?;
        let schema = &*host.schema;
        let located = match (table.into_option(), column.into_option()) {
            (Some(table), Some(column)) => located(&known_column(known(schema, table)?, column)?.origin),
            (Some(table), None) => located(&known(schema, table)?.origin),
            (None, Some(_)) => bail!("warn's column names a column of the table its table names: give both"),
            (None, None) => evidence,
        };
        let mut warning = Diagnostic::new(message);
        if let Some(source) = located["source"].as_str() {
            let line = located["line"].as_u64().or_else(|| located["location"]["line"].as_u64());
            warning = warning.at(source, line);
        }
        warning.code = Some(host.stage.to_owned());
        host.runtime.warn(warning);
        Ok(NoneType)
    }
}
