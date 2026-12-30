//! Starlark scripts that compose the built-in (experimental, decision 0100): a team's conventions as a script, the
//! conformance test (a script's conventions give exactly the extraction the same convention in Rust does), the
//! factories' arguments, and where a script's failures point.

use projections_extractor_sdk::testing::Process;
use projections_extractor_sdk::{Context, Diagnostic, Failed, repository_files};
use projections_extractor_sql_ddl::scripting::{Script, collect_script};
use projections_extractor_sql_ddl::{STAGE_APPLY, Stage, defaults, extract};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

const CUSTOMERS: &str = "-- @owner growth
CREATE TABLE customers (
    id bigserial PRIMARY KEY,
    email text NOT NULL UNIQUE, -- @pii
    -- @pii
    name text NOT NULL,
    plan text NOT NULL DEFAULT 'free'
);
";

const AUDIT: &str = "CREATE TABLE audit_log (id bigserial PRIMARY KEY, customer_id bigint REFERENCES customers);
";

const SCRATCH: &str = "CREATE TABLE scratch_imports (payload text);
";

/// What `run` makes of the migrations, in a run `trusted` or not: the normalized extraction, or its failure, and the
/// warnings either way.
fn run_on(trusted: bool, run: impl FnOnce(&Context) -> anyhow::Result<Value>) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    let root = tempfile::tempdir().unwrap();
    let migrations = root.path().join("db/migrations");
    fs::create_dir_all(&migrations).unwrap();
    fs::write(migrations.join("001_customers.sql"), CUSTOMERS).unwrap();
    fs::write(migrations.join("002_audit.sql"), AUDIT).unwrap();
    fs::write(migrations.join("003_scratch.sql"), SCRATCH).unwrap();
    let definition = json!({"id": "schema", "extractor": "sql-schema", "inputs": {"team": "growth"}});
    let process = Process {
        trusted,
        ..Process::new(root.path())
    };
    let context = process
        .context(root.path(), definition)
        .with_files(repository_files(root.path()).unwrap());
    let extraction = run(&context)
        .and_then(|extraction| context.finish(extraction))
        .map(|extraction| projections_engine::normalize(&extraction, "").unwrap());
    (extraction, context.warnings())
}

/// The extraction `source`, a script named `extract.star`, composes, in a trusted run.
fn scripted(source: &str) -> (anyhow::Result<Value>, Vec<Diagnostic>) {
    let script = Script {
        path: "extract.star".to_owned(),
        source: source.to_owned(),
    };
    run_on(true, |cx| collect_script(cx, &script))
}

/// The first diagnostic of the failure `source` ends with.
fn first(source: &str) -> Diagnostic {
    let error = scripted(source).0.expect_err("the script should fail");
    let failed = error
        .downcast_ref::<Failed>()
        .unwrap_or_else(|| panic!("not a reported failure: {error:#}"));
    failed.first.clone().expect("a first diagnostic")
}

fn entity<'a>(extraction: &'a Value, id: &str) -> Option<&'a Value> {
    extraction["entities"].as_array().unwrap().iter().find(|entity| entity["id"] == id)
}

/// The README's tags: `-- @owner <team>` above a table names its owner, and `-- @pii` beside a column marks it as
/// personal data.
const TAGS: &str = r#"load("@projections/sql", "sql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return sql.defaults(options).after(sql.APPLY, stage("acme/tags", tags))

def tags(context):
    for table in context.tables():
        for comment in table["comments"]:
            if comment.startswith("@owner "):
                context.value(table["name"], "owner", comment[len("@owner "):])
        for column in table["columns"]:
            if "@pii" in column["comments"]:
                context.value(table["name"], "pii", True, column = column["name"])
"#;

/// [`TAGS`] as a Rust stage.
fn tags() -> Stage {
    Stage::new("acme/tags", |database| {
        for table in &mut database.schema.tables {
            let owner = table.comments.iter().find_map(|c| c.strip_prefix("@owner ")).map(str::to_owned);
            if let Some(owner) = owner {
                table.data.insert("owner".into(), json!(owner));
            }
            for column in &mut table.columns {
                if column.comments.iter().any(|c| c == "@pii") {
                    column.options.insert("pii".into(), json!(true));
                }
            }
        }
        Ok(())
    })
}

#[test]
fn a_script_composes_the_same_extraction_as_the_same_stage_in_rust() {
    let (script, _) = scripted(TAGS);
    let (rust, _) = run_on(true, |cx| extract(cx, |options| defaults(options).after(STAGE_APPLY, [tags()])));
    let script = script.unwrap();
    assert_eq!(script, rust.unwrap());
    assert_eq!(entity(&script, "table:customers").unwrap()["data"]["owner"], "growth");
    assert_eq!(entity(&script, "column:table%3Acustomers/email").unwrap()["data"]["pii"], true);
}

#[test]
fn a_teams_conventions_as_a_script() {
    let (extraction, warnings) = scripted(
        r#"load("@projections/sql", "sql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return sql.defaults(options).after(sql.APPLY, rules(inputs["team"]))

def rules(team):
    def run(context):
        if context.dialect() != "postgresql":
            fail("expected PostgreSQL, not {}".format(context.dialect()))
        for table in context.tables():
            if table["name"].startswith("scratch_"):
                context.remove(table["name"])
            elif not [c for c in table["constraints"] if c["kind"] == "primary-key"]:
                context.warn("no primary key", table = table["name"])
            else:
                context.value(table["name"], "team", team)
        for key in context.foreign_keys():
            if key["to"] == "customers" and key["references"] != ["id"]:
                context.warn("not keyed by id", table = key["from"], column = key["columns"][0])
        plan = context.table("customers")["columns"][3]
        if plan["default"] != "'free'" or plan["type"] != "text":
            context.warn("unexpected plan column: {}".format(plan), table = "customers", column = "plan")
    return stage("acme/rules", run)
"#,
    );
    let extraction = extraction.unwrap();
    assert_eq!(entity(&extraction, "table:customers").unwrap()["data"]["team"], "growth");
    assert_eq!(entity(&extraction, "table:audit_log").unwrap()["data"]["team"], "growth");
    assert!(entity(&extraction, "table:scratch_imports").is_none());
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn a_script_s_warning_points_at_the_table_or_column_it_names() {
    let (extraction, warnings) = scripted(
        r#"load("@projections/sql", "sql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return sql.defaults(options).after(sql.APPLY, stage("acme/lint", lint))

def lint(context):
    context.warn("no primary key", table = "scratch_imports")
    context.warn("personal data", table = "customers", column = "name")
    context.warn("a note")
"#,
    );
    extraction.unwrap();
    let at: Vec<(Option<&str>, Option<u64>, &str)> = warnings
        .iter()
        .map(|warning| (warning.path.as_deref(), warning.line, warning.code.as_deref().unwrap_or_default()))
        .collect();
    assert_eq!(
        at,
        [
            (Some("db/migrations/003_scratch.sql"), Some(1), "acme/lint"),
            (Some("db/migrations/001_customers.sql"), Some(6), "acme/lint"),
            (Some("extract.star"), Some(10), "acme/lint"),
        ]
    );
}

#[test]
fn a_factory_takes_its_inputs_and_checks_them_as_the_definition_s_are() {
    let (extraction, _) = scripted(
        r#"load("@projections/sql", "sql")

def pipeline(options, inputs):
    return sql.defaults(options).replace(sql.APPLY, sql.apply(exclude = ["scratch_*"])).replace(sql.TYPES, sql.types(names = ["citext"]))
"#,
    );
    let extraction = extraction.unwrap();
    assert!(entity(&extraction, "table:scratch_imports").is_none());
    assert!(entity(&extraction, "table:customers").is_some());

    let failed = first(
        "load('@projections/sql', 'sql')\n\ndef pipeline(options, inputs):\n    return sql.defaults(options).replace(sql.FILES, sql.files(layout = 'nope'))\n",
    );
    assert_eq!(failed.line, Some(4), "{}", failed.message);
    assert!(failed.message.contains("inputs.layout is nope"), "{}", failed.message);
}

#[test]
fn a_stage_after_the_tables_stage_reads_but_cant_change_the_schema() {
    let failed = first(
        r#"load("@projections/sql", "sql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return sql.defaults(options).after(sql.TABLES, stage("acme/late", late))

def late(context):
    if context.table("customers"):
        context.value("customers", "owner", "growth")
"#,
    );
    assert_eq!(failed.line, Some(9), "{}", failed.message);
    assert!(failed.message.contains("put this stage before it"), "{}", failed.message);
}

#[test]
fn what_a_script_gets_wrong_fails_at_its_line() {
    let script = |body: &str| {
        format!(
            "load('@projections/sql', 'sql')\nload('@projections/sdk/extractor', 'stage')\n\ndef pipeline(options, inputs):\n    return sql.defaults(options).after(sql.APPLY, stage('acme/wrong', wrong))\n\ndef wrong(context):\n    {body}\n"
        )
    };
    for (body, message) in [
        ("context.value('nowhere', 'owner', 'growth')", "no table or view named"),
        ("context.value('customers', 'owner', 'growth', column = 'nope')", "no column named"),
        ("context.value('customers', 'tags', ['a'])", "not a list or dict"),
        ("context.value('customers', 'type', 'uuid', column = 'id')", "draws from the SQL"),
        ("context.value('customers', 'namespace', 'billing')", "draws from the SQL"),
        ("context.remove('nowhere')", "no table or view named"),
        ("context.warn('lost', column = 'id')", "give both"),
    ] {
        let failed = first(&script(body));
        assert_eq!(failed.line, Some(8), "{body}: {}", failed.message);
        assert!(failed.message.contains(message), "{body}: {}", failed.message);
    }
}

#[test]
fn a_script_runs_only_when_the_run_is_trusted() {
    let script = Script {
        path: "extract.star".to_owned(),
        source: "fail('never runs')\n".to_owned(),
    };
    let (result, _) = run_on(false, |cx| collect_script(cx, &script));
    let error = result.unwrap_err();
    assert!(format!("{error:#}").contains("--trust"), "{error:#}");
}

#[test]
fn the_readme_s_script_runs() {
    let readme = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("README.md")).unwrap();
    let block = readme
        .split("```python\n")
        .nth(1)
        .and_then(|rest| rest.split("```").next())
        .expect("a Starlark block in the README");
    let (extraction, _) = scripted(block);
    let extraction = extraction.unwrap();
    assert_eq!(entity(&extraction, "table:customers").unwrap()["data"]["owner"], "growth");
    assert_eq!(entity(&extraction, "column:table%3Acustomers/name").unwrap()["data"]["pii"], true);
}
