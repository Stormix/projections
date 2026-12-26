//! `forge/v1` and `v2` are a synthetic forge's xorm models (the shape of Gitea's) before and after a change that
//! adds runner groups; `shop` is a GORM shop. Their extractions are read from Go source alone; the forge's are the
//! `database` renderer's Go ORM scenario (`PROJECTIONS_UPDATE_GOLDEN=1` rewrites them).

use projections_extractor_go_orm_schema::collect;
use projections_extractor_sdk::testing::{self, golden};
use projections_extractor_sdk::{normalize_extraction, repository_files};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn extract(root: &Path, inputs: Value) -> Value {
    let files = repository_files(root).unwrap();
    let definition = json!({"id": "schema", "extractor": "go-orm-schema", "inputs": inputs});
    testing::extract(&testing::context(root, definition).with_files(files), collect).unwrap()
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap_or_else(|| panic!("no entity {id}"))
}

fn labels(extraction: &Value, kind: &str) -> Vec<String> {
    let mut found: Vec<String> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == kind)
        .map(|entity| entity["label"].as_str().unwrap().to_owned())
        .collect();
    found.sort();
    found
}

/// The foreign keys: `(table, column, target, inferred)`.
fn foreign_keys(extraction: &Value) -> Vec<(String, String, String, bool)> {
    let mut found: Vec<(String, String, String, bool)> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["data"]["type"] == "foreign-key")
        .map(|entity| {
            let data = &entity["data"];
            (
                data["table"].as_str().unwrap().trim_start_matches("table:").to_owned(),
                data["columns"][0].as_str().unwrap().to_owned(),
                data["target"].as_str().unwrap().trim_start_matches("table:").to_owned(),
                data["inferred"] == true,
            )
        })
        .collect();
    found.sort();
    found
}

#[test]
fn xorm_models_are_tables_named_by_the_mapper_with_inferred_foreign_keys() {
    let head = extract(&fixtures().join("forge/v2"), json!({}));
    assert_eq!(head["presence"], "present");
    assert_eq!(
        labels(&head, "table"),
        [
            "action_runner",
            "action_runner_access",
            "action_runner_group",
            "repository",
            "star",
            "user"
        ]
    );
    // GonicMapper, as db.NewEngine configures it: OwnerID is owner_id, UUID uuid.
    let group = entity(&head, "column:table%3Aaction_runner_group/owner_id");
    assert_eq!(group["data"]["type"], "int64");
    assert_eq!(
        (&group["data"]["nullable"], &group["data"]["default"]),
        (&json!(false), &json!("0"))
    );
    assert_eq!(
        entity(&head, "column:table%3Aaction_runner/uuid")["data"]["databaseType"],
        "CHAR(36)"
    );
    // An embedded db.Base's columns are the table's own, read through its import.
    let created = entity(&head, "column:table%3Auser/created_unix");
    assert_eq!(
        (&created["data"]["field"], &created["data"]["role"]),
        (&json!("CreatedUnix"), &json!("created"))
    );
    // A TableName() method names its table; the mapper names the rest.
    assert_eq!(entity(&head, "table:action_runner_access")["data"]["tableName"], "TableName()");
    // UNIQUE(owner_name) on two fields is one composite unique key.
    let unique = entity(&head, "constraint:table%3Aaction_runner_group/unique/owner_name");
    assert_eq!(unique["data"]["columns"], json!(["owner_id", "lower_name"]));
    // xorm declares no foreign keys: <table>_id columns are linked to the table they name, marked inferred.
    assert_eq!(
        foreign_keys(&head),
        [
            (
                "action_runner".into(),
                "action_runner_group_id".into(),
                "action_runner_group".into(),
                true
            ),
            ("action_runner".into(), "repository_id".into(), "repository".into(), true),
            (
                "action_runner_access".into(),
                "action_runner_group_id".into(),
                "action_runner_group".into(),
                true
            ),
            ("action_runner_access".into(), "repository_id".into(), "repository".into(), true),
            ("star".into(), "repository_id".into(), "repository".into(), true),
            ("star".into(), "user_id".into(), "user".into(), true),
        ]
    );
    let inferred = head["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .find(|relationship| relationship["kind"] == "foreign-key")
        .unwrap();
    assert_eq!(inferred["confidence"], "derived");
    // owner_id names no table, so it isn't linked; a field tagged "-" isn't a column.
    assert!(!foreign_keys(&head).iter().any(|(_, column, ..)| column == "owner_id"));
    assert!(head["entities"].as_array().unwrap().iter().all(|entity| entity["label"] != "repos"));
    // Only declared keys when inference is off.
    assert!(foreign_keys(&extract(&fixtures().join("forge/v2"), json!({"inferForeignKeys": false}))).is_empty());
}

#[test]
fn the_database_renderer_scenario_is_this_extractor_s_output() {
    let renderer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/database/fixtures");
    for (revision, name) in [("v1", "go-orm-forge-before.json"), ("v2", "go-orm-forge-after.json")] {
        let extraction = normalize_extraction(&extract(&fixtures().join("forge").join(revision), json!({}))).unwrap();
        golden(&renderer.join(name), &extraction);
    }
}

#[test]
fn gorm_models_have_their_associations_foreign_keys() {
    let shop = extract(&fixtures().join("shop"), json!({}));
    assert_eq!(
        labels(&shop, "table"),
        [
            "accounts",
            "customers",
            "order_lines",
            "orders",
            "products",
            "profiles",
            "sessions",
            "tags",
            "tenants"
        ]
    );
    // gorm.Model's fields are the customer's own; its ID is the key.
    let id = entity(&shop, "column:table%3Acustomers/id");
    assert_eq!((&id["data"]["primaryKey"], &id["data"]["type"]), (&json!(true), &json!("uint")));
    assert_eq!(entity(&shop, "column:table%3Acustomers/deleted_at")["data"]["role"], "deleted");
    assert_eq!(entity(&shop, "column:table%3Aorders/coupon")["data"]["field"], "CouponCode");
    assert_eq!(entity(&shop, "column:table%3Aproducts/sku")["data"]["databaseType"], "varchar(64)");
    assert_eq!(entity(&shop, "column:table%3Aprofiles/bio")["data"]["nullable"], true);
    // Unexported and "-" fields aren't columns; association fields aren't either.
    for column in ["internal", "note", "customer", "lines", "tags", "profile", "orders"] {
        assert!(
            !shop["entities"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entity| entity["kind"] == "column" && entity["label"] == column),
            "{column}"
        );
    }
    // belongs-to, has-one and has-many declare their keys; OrderLine.ProductID, with no association, is inferred.
    assert_eq!(
        foreign_keys(&shop),
        [
            ("order_lines".into(), "order_id".into(), "orders".into(), false),
            ("order_lines".into(), "product_id".into(), "products".into(), true),
            ("orders".into(), "customer_id".into(), "customers".into(), false),
            ("profiles".into(), "customer_id".into(), "customers".into(), false),
            ("sessions".into(), "account_tenant_id".into(), "accounts".into(), false),
        ]
    );
    // A composite association key pairs its fields with the references by position.
    let composite = shop["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["data"]["type"] == "foreign-key" && entity["data"]["table"] == "table:sessions")
        .unwrap();
    assert_eq!(
        (&composite["data"]["columns"], &composite["data"]["references"]),
        (&json!(["account_tenant_id", "account_id"]), &json!(["tenant_id", "id"]))
    );
    let many = shop["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .find(|relationship| relationship["kind"] == "many-to-many")
        .unwrap();
    assert_eq!(
        (&many["from"], &many["to"], &many["data"]["joinTable"]),
        (&json!("table:products"), &json!("table:tags"), &json!("product_tags"))
    );
    // A composite named index, and a model the call names that no file declares.
    assert_eq!(
        entity(&shop, "constraint:table%3Aorders/index/idx_customer_placed")["data"]["columns"],
        json!(["customer_id", "placed_at"])
    );
    assert_eq!(
        shop["metadata"]["unresolved"][0]["reason"],
        "registers models.Missing, which no Go file read declares as a struct"
    );
}

#[test]
fn a_revision_that_registers_no_models_is_absent() {
    let directory = std::env::temp_dir().join(format!("go-orm-schema-absent-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("main.go"), "package main\n\nfunc main() {}\n").unwrap();
    let extraction = extract(&directory, json!({}));
    std::fs::remove_dir_all(&directory).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["entities"], json!([]));
}

/// Writes `files` (path, contents) under a fresh scratch directory named for `name`, and extracts it.
fn extract_files(name: &str, files: &[(&str, &str)]) -> Value {
    let root = std::env::temp_dir().join(format!("go-orm-schema-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    for (path, contents) in files {
        let path = root.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }
    let extraction = extract(&root, json!({}));
    std::fs::remove_dir_all(&root).unwrap();
    extraction
}

/// A function of the application's own named `Sync`, called with composite literals as xorm's would be, in code that
/// imports no ORM.
const PROXY_AGENT: &str = r#"package agent

import (
	"example.com/proxy/lib"
	localproxycfg "example.com/proxy/agent/proxycfg-sources/local"
)

func (a *Agent) Start() {
	go localproxycfg.Sync(&lib.StopChannelContext{StopCh: a.shutdownCh}, localproxycfg.SyncConfig{Manager: a.proxyConfig, NodeName: a.config.NodeName})
}
"#;

const PROXY_SYNC: &str = r#"package local

import "context"

type SyncConfig struct {
	Manager  any
	NodeName string
}

func Sync(ctx context.Context, cfg SyncConfig) {}
"#;

const PROXY_LIB: &str = "package lib\n\ntype StopChannelContext struct {\n\tStopCh <-chan struct{}\n}\n";

#[test]
fn a_function_named_sync_that_isnt_the_orm_s_registers_no_models() {
    let extraction = extract_files(
        "proxy",
        &[
            ("go.mod", "module example.com/proxy\n"),
            ("agent/agent.go", PROXY_AGENT),
            ("agent/proxycfg-sources/local/sync.go", PROXY_SYNC),
            ("lib/stop.go", PROXY_LIB),
        ],
    );
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["entities"], json!([]));
}

#[test]
fn an_xorm_engine_s_sync_still_registers_its_models() {
    let main = "package main\n\nimport \"xorm.io/xorm\"\n\ntype User struct {\n\tID   int64 `xorm:\"pk autoincr\"`\n\tName string\n}\n\nfunc main() {\n\tengine, err := xorm.NewEngine(\"sqlite3\", \"app.db\")\n\tif err != nil {\n\t\treturn\n\t}\n\tengine.Sync(new(User))\n}\n";
    let extraction = extract_files("engine", &[("go.mod", "module example.com/app\n"), ("main.go", main)]);
    assert_eq!(labels(&extraction, "table"), ["user"]);
    assert_eq!(extraction["metadata"]["framework"], "xorm");
    // The application's own Sync beside it still registers nothing.
    let extraction = extract_files(
        "engine-and-proxy",
        &[
            ("go.mod", "module example.com/proxy\n"),
            ("main.go", main),
            ("agent/agent.go", PROXY_AGENT),
            ("agent/proxycfg-sources/local/sync.go", PROXY_SYNC),
            ("lib/stop.go", PROXY_LIB),
        ],
    );
    assert_eq!(labels(&extraction, "table"), ["user"]);
    assert_eq!(extraction["metadata"]["sources"], json!(["main.go"]));
}

/// Copies a fixture into a scratch directory, under `prefix`, with `changes` applied (path, contents).
fn scratch(fixture: &str, prefix: &str, changes: &[(&str, &str)]) -> PathBuf {
    fn copy(from: &Path, to: &Path) {
        std::fs::create_dir_all(to).unwrap();
        for entry in std::fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_dir() {
                copy(&entry.path(), &to.join(entry.file_name()));
            } else {
                std::fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
            }
        }
    }
    let root = std::env::temp_dir().join(format!("go-orm-schema-{}-{}", std::process::id(), prefix.replace('/', "-")));
    let _ = std::fs::remove_dir_all(&root);
    copy(&fixtures().join(fixture), &root.join(prefix));
    for (path, contents) in changes {
        std::fs::write(root.join(prefix).join(path), contents).unwrap();
    }
    root
}

#[test]
fn imports_resolve_through_a_module_below_the_root_and_table_names_through_any_file() {
    // The forge's module is under server/: example.com/forge/models/db is server/models/db.
    let root = scratch(
        "forge/v2",
        "server",
        &[
            (
                "models/actions/runner_group.go",
                "package actions\n\nimport \"example.com/forge/models/db\"\n\ntype ActionRunnerAccess struct {\n\tID int64 `xorm:\"pk autoincr\"`\n}\n\nfunc init() { db.RegisterModel(new(ActionRunnerAccess)) }\n",
            ),
            (
                "models/actions/table_names.go",
                "package actions\n\nfunc (ActionRunnerAccess) TableName() string { return \"runner_access\" }\n",
            ),
        ],
    );
    let extraction = extract(&root, json!({}));
    std::fs::remove_dir_all(&root).unwrap();
    assert_eq!(
        entity(&extraction, "column:table%3Auser/created_unix")["data"]["field"],
        "CreatedUnix"
    );
    assert_eq!(entity(&extraction, "table:runner_access")["data"]["tableName"], "TableName()");
}

/// The columns of `table`, by label, each with its field and database type.
fn columns(extraction: &Value, table: &str) -> Vec<(String, String, Value)> {
    let mut found: Vec<(String, String, Value)> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "column" && entity["data"]["table"] == format!("table:{table}"))
        .map(|entity| {
            (
                entity["label"].as_str().unwrap().to_owned(),
                entity["data"]["field"].as_str().unwrap().to_owned(),
                entity["data"]["databaseType"].clone(),
            )
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found
}

#[test]
fn an_xorm_struct_field_is_one_column_unless_it_extends_the_table() {
    let root = scratch(
        "forge/v2",
        "json",
        &[(
            "models/repo/protected_tag.go",
            r#"package repo

import "example.com/forge/models/db"

// TagRules are who may push a matching tag, stored as one JSON column.
type TagRules struct {
	AllowedUserIDs []int64
	AllowedTeamIDs []int64
}

// TagOptions are stored encoded too.
type TagOptions struct {
	RequireSigned bool
}

// TagNote is embedded without a tag: xorm stores it in one column too.
type TagNote struct {
	Text string
}

// ProtectedTag protects tags matching a pattern.
type ProtectedTag struct {
	ID       int64 `xorm:"pk autoincr"`
	RepoID   int64
	TagRules `xorm:"'rules' JSON LONGTEXT"`
	Options  TagOptions `xorm:"TEXT JSON"`
	TagNote
	db.Base `xorm:"extends"`
}

func init() { db.RegisterModel(new(ProtectedTag)) }
"#,
        )],
    );
    let extraction = extract(&root, json!({}));
    std::fs::remove_dir_all(&root).unwrap();
    assert_eq!(
        columns(&extraction, "protected_tag"),
        [
            ("created_unix".into(), "CreatedUnix".into(), json!(null)),
            ("id".into(), "ID".into(), json!(null)),
            ("options".into(), "Options".into(), json!("TEXT")),
            ("repo_id".into(), "RepoID".into(), json!(null)),
            ("rules".into(), "TagRules".into(), json!("LONGTEXT")),
            ("tag_note".into(), "TagNote".into(), json!(null)),
            ("updated_unix".into(), "UpdatedUnix".into(), json!(null)),
        ]
    );
}

#[test]
fn a_gorm_field_its_tag_types_is_a_column_not_an_association() {
    let root = scratch(
        "shop",
        "typed",
        &[
            (
                "models/settings.go",
                r#"package models

// StoreSettings keeps copies of a profile, encoded in single columns, so neither is an association.
type StoreSettings struct {
	ID       uint    `gorm:"primaryKey"`
	Contact  Profile `gorm:"serializer:json"`
	Fallback Profile `gorm:"type:json"`
	Owner    Profile
}
"#,
            ),
            (
                "cmd/server/settings.go",
                "package main\n\nimport (\n\t\"example.com/shop/models\"\n\t\"gorm.io/gorm\"\n)\n\nfunc settings(db *gorm.DB) error { return db.AutoMigrate(&models.StoreSettings{}) }\n",
            ),
        ],
    );
    let extraction = extract(&root, json!({}));
    std::fs::remove_dir_all(&root).unwrap();
    assert_eq!(
        columns(&extraction, "store_settings"),
        [
            ("contact".into(), "Contact".into(), json!(null)),
            ("fallback".into(), "Fallback".into(), json!("json")),
            ("id".into(), "ID".into(), json!(null)),
        ]
    );
    // An untagged Profile field is still an association, not a column.
    assert!(!columns(&extraction, "store_settings").iter().any(|(column, ..)| column == "owner"));
}

/// A migration package of the forge's: a package-level and a function-local snapshot of tables the models declare,
/// each synced directly.
const FORGE_MIGRATION: &str = r#"package v2

import "xorm.io/xorm"

type actionRunnerGroupV2 struct {
	ID      int64 `xorm:"pk autoincr"`
	OwnerID int64 `xorm:"UNIQUE(owner_name) NOT NULL DEFAULT 0"`
	Name    string
}

func (actionRunnerGroupV2) TableName() string { return "action_runner_group" }

// AddRunnerGroups creates the runner group tables.
func AddRunnerGroups(x *xorm.Engine) error {
	type ActionRunnerAccess struct {
		ID                  int64 `xorm:"pk autoincr"`
		ActionRunnerGroupID int64 `xorm:"UNIQUE(group_repo) NOT NULL"`
	}
	return x.Sync(new(actionRunnerGroupV2), new(ActionRunnerAccess))
}
"#;

#[test]
fn code_that_lists_its_xorm_models_reads_direct_syncs_as_schema_changes() {
    let root = scratch("forge/v2", "registry", &[]);
    let migrations = root.join("registry/models/migrations/v2");
    std::fs::create_dir_all(&migrations).unwrap();
    std::fs::write(migrations.join("v2.go"), FORGE_MIGRATION).unwrap();
    // A GORM model beside them, which RegisterModel's list doesn't cover.
    std::fs::write(
        root.join("registry/models/audit.go"),
        "package models\n\nimport \"gorm.io/gorm\"\n\ntype AuditEvent struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n\nfunc migrate(db *gorm.DB) error { return db.AutoMigrate(&AuditEvent{}) }\n",
    )
    .unwrap();
    let extraction = extract(&root, json!({}));
    std::fs::remove_dir_all(&root).unwrap();
    // RegisterModel lists the xorm models; the migration's Sync of its snapshots adds no table, and AutoMigrate's
    // still does.
    assert_eq!(
        labels(&extraction, "table"),
        [
            "action_runner",
            "action_runner_access",
            "action_runner_group",
            "audit_events",
            "repository",
            "star",
            "user"
        ]
    );
    let sources = extraction["metadata"]["sources"].as_array().unwrap();
    assert!(sources.iter().all(|source| !source.as_str().unwrap().contains("migrations")));
    assert_eq!(extraction["metadata"]["unresolved"], json!([]));
}

#[test]
fn excluded_paths_are_not_read() {
    let migration = "package migrations\n\nimport \"gorm.io/gorm\"\n\nfunc AddBio(tx *gorm.DB) error {\n\ttype Profile struct {\n\t\tID  uint `gorm:\"primaryKey\"`\n\t\tBio string\n\t}\n\treturn tx.AutoMigrate(&Profile{})\n}\n";
    let root = scratch("shop", "exclude", &[]);
    std::fs::create_dir_all(root.join("exclude/migrations")).unwrap();
    std::fs::write(root.join("exclude/migrations/0002_add_bio.go"), migration).unwrap();
    let everything = extract(&root, json!({}));
    let excluded = extract(&root, json!({"exclude": ["exclude/migrations"]}));
    std::fs::remove_dir_all(&root).unwrap();
    // Without a list of models, every AutoMigrate declares one, the migration's snapshot too.
    let profiles = |extraction: &Value| {
        labels(extraction, "table")
            .into_iter()
            .filter(|table| table.starts_with("profiles"))
            .count()
    };
    assert_eq!(profiles(&everything), 2);
    assert_eq!(profiles(&excluded), 1);
    assert!(
        excluded["metadata"]["sources"]
            .as_array()
            .unwrap()
            .iter()
            .all(|source| !source.as_str().unwrap().starts_with("exclude/migrations"))
    );
}

#[test]
fn a_register_model_call_keeps_the_list_even_when_it_names_no_model() {
    let source = |registers: &str| {
        format!(
            "package main\n\nimport \"xorm.io/xorm\"\n\ntype User struct {{\n\tID int64 `xorm:\"pk autoincr\"`\n}}\n\ntype userV2 struct {{\n\tID   int64\n\tName string\n}}\n\nfunc (userV2) TableName() string {{ return \"user\" }}\n\nvar models = []any{{new(User)}}\n\n// RegisterModel's declaration isn't a call to it.\nfunc RegisterModel(beans ...any) {{}}\n\n{registers}\nfunc migrate(x *xorm.Engine) error {{ return x.Sync(new(userV2)) }}\n"
        )
    };
    let directory = std::env::temp_dir().join(format!("go-orm-schema-unnamed-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("main.go"), source("")).unwrap();
    let synced = extract(&directory, json!({}));
    std::fs::write(directory.join("main.go"), source("func init() { RegisterModel(models...) }\n")).unwrap();
    let listed = extract(&directory, json!({}));
    std::fs::remove_dir_all(&directory).unwrap();
    // Without a list, the Sync declares its model.
    assert_eq!(labels(&synced, "table"), ["user"]);
    assert_eq!(entity(&synced, "table:user")["data"]["struct"], "userV2");
    // A list passed as a slice still makes the Sync a schema change; the call it can't read is reported.
    assert_eq!(listed["presence"], "present");
    assert_eq!(labels(&listed, "table"), Vec::<String>::new());
    assert_eq!(
        listed["metadata"]["unresolved"][0]["reason"],
        "calls RegisterModel with no model named as new(T), &T{} or T{}, so its models aren't read"
    );
}
