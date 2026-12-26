package goorm_test

// forge/v1 and v2 are a synthetic forge's xorm models (the shape of Gitea's) before and after a change that adds runner
// groups; shop is a GORM shop. Their extractions are read from Go source alone; the forge's are the database renderer's
// Go ORM scenario.

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// foreignKey is a foreign key as the tests compare them: its table, its first column, its target and whether it is
// inferred.
type foreignKey struct {
	table, column, target string
	inferred              bool
}

func foreignKeys(extraction map[string]any) []foreignKey {
	found := []foreignKey{}
	for _, item := range items(extraction, "entities") {
		d := data(item)
		if d["type"] != "foreign-key" {
			continue
		}
		found = append(found, foreignKey{
			strings.TrimPrefix(d["table"].(string), "table:"),
			d["columns"].([]any)[0].(string),
			strings.TrimPrefix(d["target"].(string), "table:"),
			d["inferred"] == true,
		})
	}
	slices.SortFunc(found, func(a, b foreignKey) int {
		return strings.Compare(fmt.Sprint(a), fmt.Sprint(b))
	})
	return found
}

func TestXormModelsAreTablesNamedByTheMapperWithInferredForeignKeys(t *testing.T) {
	head := extract(t, copyFixture(t, "forge/v2"), map[string]any{})
	if head["presence"] != "present" {
		t.Fatalf("presence %v", head["presence"])
	}
	want := []string{"action_runner", "action_runner_access", "action_runner_group", "repository", "star", "user"}
	if got := labels(head, "table"); !reflect.DeepEqual(got, want) {
		t.Errorf("tables %v", got)
	}
	// GonicMapper, as db.NewEngine configures it: OwnerID is owner_id, UUID uuid.
	group := data(entity(t, head, "column:table%3Aaction_runner_group/owner_id"))
	if group["type"] != "int64" || group["nullable"] != false || group["default"] != "0" {
		t.Errorf("owner_id %v", group)
	}
	if got := data(entity(t, head, "column:table%3Aaction_runner/uuid"))["databaseType"]; got != "CHAR(36)" {
		t.Errorf("uuid %v", got)
	}
	// An embedded db.Base's columns are the table's own, read through its import.
	created := data(entity(t, head, "column:table%3Auser/created_unix"))
	if created["field"] != "CreatedUnix" || created["role"] != "created" {
		t.Errorf("created_unix %v", created)
	}
	// A TableName() method names its table; the mapper names the rest.
	if got := data(entity(t, head, "table:action_runner_access"))["tableName"]; got != "TableName()" {
		t.Errorf("tableName %v", got)
	}
	// UNIQUE(owner_name) on two fields is one composite unique key.
	unique := data(entity(t, head, "constraint:table%3Aaction_runner_group/unique/owner_name"))
	if !reflect.DeepEqual(unique["columns"], []any{"owner_id", "lower_name"}) {
		t.Errorf("unique %v", unique)
	}
	// xorm declares no foreign keys: <table>_id columns are linked to the table they name, marked inferred.
	wantKeys := []foreignKey{
		{"action_runner", "action_runner_group_id", "action_runner_group", true},
		{"action_runner", "repository_id", "repository", true},
		{"action_runner_access", "action_runner_group_id", "action_runner_group", true},
		{"action_runner_access", "repository_id", "repository", true},
		{"star", "repository_id", "repository", true},
		{"star", "user_id", "user", true},
	}
	if got := foreignKeys(head); !reflect.DeepEqual(got, wantKeys) {
		t.Errorf("foreign keys %v", got)
	}
	for _, relationship := range items(head, "relationships") {
		if relationship["kind"] == "foreign-key" && relationship["confidence"] != "derived" {
			t.Errorf("an inferred link is %v", relationship["confidence"])
		}
	}
	// A field tagged "-" isn't a column.
	for _, item := range items(head, "entities") {
		if item["label"] == "repos" {
			t.Error("a field tagged - is a column")
		}
	}
	// Only declared keys when inference is off.
	if got := foreignKeys(extract(t, copyFixture(t, "forge/v2"), map[string]any{"inferForeignKeys": false})); len(got) > 0 {
		t.Errorf("inferred without inference: %v", got)
	}
}

// engineNormalized is an extraction as the Engine stores it, for comparing with what it stored: a relationship without
// data has empty data.
func engineNormalized(extraction map[string]any) map[string]any {
	for _, relationship := range items(extraction, "relationships") {
		if _, ok := relationship["data"]; !ok {
			relationship["data"] = map[string]any{}
		}
	}
	return extraction
}

func TestTheDatabaseRendererScenarioIsThisExtractorsOutput(t *testing.T) {
	renderer := filepath.Join("..", "..", "..", "renderers", "database", "fixtures")
	for _, revision := range []struct{ fixture, file string }{{"forge/v1", "go-orm-forge-before.json"}, {"forge/v2", "go-orm-forge-after.json"}} {
		text, err := os.ReadFile(filepath.Join(renderer, revision.file))
		if err != nil {
			t.Fatal(err)
		}
		got := engineNormalized(extract(t, copyFixture(t, revision.fixture), map[string]any{}))
		if canonical(t, got) != canonical(t, decode(t, text)) {
			t.Errorf("%s isn't the extraction of %s", revision.file, revision.fixture)
		}
	}
}

func TestGormModelsHaveTheirAssociationsForeignKeys(t *testing.T) {
	shop := extract(t, copyFixture(t, "shop"), map[string]any{})
	want := []string{"accounts", "customers", "order_lines", "orders", "products", "profiles", "sessions", "tags", "tenants"}
	if got := labels(shop, "table"); !reflect.DeepEqual(got, want) {
		t.Errorf("tables %v", got)
	}
	// gorm.Model's fields are the customer's own; its ID is the key.
	if id := data(entity(t, shop, "column:table%3Acustomers/id")); id["primaryKey"] != true || id["type"] != "uint" {
		t.Errorf("id %v", id)
	}
	for id, field := range map[string][2]any{
		"column:table%3Acustomers/deleted_at": {"role", "deleted"},
		"column:table%3Aorders/coupon":        {"field", "CouponCode"},
		"column:table%3Aproducts/sku":         {"databaseType", "varchar(64)"},
		"column:table%3Aprofiles/bio":         {"nullable", true},
	} {
		if got := data(entity(t, shop, id))[field[0].(string)]; got != field[1] {
			t.Errorf("%s %v is %v", id, field[0], got)
		}
	}
	// Unexported and "-" fields aren't columns; association fields aren't either.
	for _, column := range []string{"internal", "note", "customer", "lines", "tags", "profile", "orders"} {
		for _, item := range items(shop, "entities") {
			if item["kind"] == "column" && item["label"] == column {
				t.Errorf("%s is a column", column)
			}
		}
	}
	// belongs-to, has-one and has-many declare their keys; OrderLine.ProductID, with no association, is inferred.
	wantKeys := []foreignKey{
		{"order_lines", "order_id", "orders", false},
		{"order_lines", "product_id", "products", true},
		{"orders", "customer_id", "customers", false},
		{"profiles", "customer_id", "customers", false},
		{"sessions", "account_tenant_id", "accounts", false},
	}
	if got := foreignKeys(shop); !reflect.DeepEqual(got, wantKeys) {
		t.Errorf("foreign keys %v", got)
	}
	// A composite association key pairs its fields with the references by position.
	for _, item := range items(shop, "entities") {
		if d := data(item); d["type"] == "foreign-key" && d["table"] == "table:sessions" {
			if !reflect.DeepEqual(d["columns"], []any{"account_tenant_id", "account_id"}) || !reflect.DeepEqual(d["references"], []any{"tenant_id", "id"}) {
				t.Errorf("composite key %v", d)
			}
		}
	}
	found := false
	for _, relationship := range items(shop, "relationships") {
		if relationship["kind"] == "many-to-many" {
			found = true
			if relationship["from"] != "table:products" || relationship["to"] != "table:tags" || data(relationship)["joinTable"] != "product_tags" {
				t.Errorf("many-to-many %v", relationship)
			}
		}
	}
	if !found {
		t.Error("no many-to-many link")
	}
	// A composite named index, and a model the call names that no file declares.
	index := data(entity(t, shop, "constraint:table%3Aorders/index/idx_customer_placed"))
	if !reflect.DeepEqual(index["columns"], []any{"customer_id", "placed_at"}) {
		t.Errorf("index %v", index)
	}
	unresolved := shop["metadata"].(map[string]any)["unresolved"].([]any)[0].(map[string]any)
	if unresolved["reason"] != "registers models.Missing, which no Go file read declares as a struct" {
		t.Errorf("unresolved %v", unresolved)
	}
}

func TestARevisionThatRegistersNoModelsIsAbsent(t *testing.T) {
	root := t.TempDir()
	writeFiles(t, root, map[string]string{"main.go": "package main\n\nfunc main() {}\n"})
	extraction := extract(t, root, map[string]any{})
	if extraction["presence"] != "absent" || len(items(extraction, "entities")) > 0 {
		t.Errorf("%v", extraction)
	}
}

// proxyAgent calls a function of the application's own named Sync with composite literals, as xorm's would be, in code
// that imports no ORM.
const proxyAgent = `package agent

import (
	"example.com/proxy/lib"
	localproxycfg "example.com/proxy/agent/proxycfg-sources/local"
)

func (a *Agent) Start() {
	go localproxycfg.Sync(&lib.StopChannelContext{StopCh: a.shutdownCh}, localproxycfg.SyncConfig{Manager: a.proxyConfig, NodeName: a.config.NodeName})
}
`

const proxySync = `package local

import "context"

type SyncConfig struct {
	Manager  any
	NodeName string
}

func Sync(ctx context.Context, cfg SyncConfig) {}
`

const proxyLib = "package lib\n\ntype StopChannelContext struct {\n\tStopCh <-chan struct{}\n}\n"

func proxy(files map[string]string) map[string]string {
	files["go.mod"] = "module example.com/proxy\n"
	files["agent/agent.go"] = proxyAgent
	files["agent/proxycfg-sources/local/sync.go"] = proxySync
	files["lib/stop.go"] = proxyLib
	return files
}

func TestAFunctionNamedSyncThatIsntTheORMsRegistersNoModels(t *testing.T) {
	root := t.TempDir()
	writeFiles(t, root, proxy(map[string]string{}))
	extraction := extract(t, root, map[string]any{})
	if extraction["presence"] != "absent" || len(items(extraction, "entities")) > 0 {
		t.Errorf("%v", extraction)
	}
}

func TestAnXormEnginesSyncStillRegistersItsModels(t *testing.T) {
	main := "package main\n\nimport \"xorm.io/xorm\"\n\ntype User struct {\n\tID   int64 `xorm:\"pk autoincr\"`\n\tName string\n}\n\nfunc main() {\n\tengine, err := xorm.NewEngine(\"sqlite3\", \"app.db\")\n\tif err != nil {\n\t\treturn\n\t}\n\tengine.Sync(new(User))\n}\n"
	root := t.TempDir()
	writeFiles(t, root, map[string]string{"go.mod": "module example.com/app\n", "main.go": main})
	extraction := extract(t, root, map[string]any{})
	if !reflect.DeepEqual(labels(extraction, "table"), []string{"user"}) || extraction["metadata"].(map[string]any)["framework"] != "xorm" {
		t.Errorf("%v", extraction)
	}
	// The application's own Sync beside it still registers nothing.
	root = t.TempDir()
	writeFiles(t, root, proxy(map[string]string{"main.go": main}))
	extraction = extract(t, root, map[string]any{})
	sources := extraction["metadata"].(map[string]any)["sources"]
	if !reflect.DeepEqual(labels(extraction, "table"), []string{"user"}) || !reflect.DeepEqual(sources, []any{"main.go"}) {
		t.Errorf("%v %v", labels(extraction, "table"), sources)
	}
}

// scratch is a copy of the fixture, below prefix, with changes (path to text) written over it.
func scratch(t *testing.T, fixture, prefix string, changes map[string]string) string {
	t.Helper()
	root := t.TempDir()
	if err := os.CopyFS(filepath.Join(root, prefix), os.DirFS(filepath.Join(fixtures, filepath.FromSlash(fixture)))); err != nil {
		t.Fatal(err)
	}
	prefixed := map[string]string{}
	for path, text := range changes {
		prefixed[prefix+"/"+path] = text
	}
	writeFiles(t, root, prefixed)
	return root
}

func TestImportsResolveThroughAModuleBelowTheRootAndTableNamesThroughAnyFile(t *testing.T) {
	// The forge's module is under server/: example.com/forge/models/db is server/models/db.
	root := scratch(t, "forge/v2", "server", map[string]string{
		"models/actions/runner_group.go": "package actions\n\nimport \"example.com/forge/models/db\"\n\ntype ActionRunnerAccess struct {\n\tID int64 `xorm:\"pk autoincr\"`\n}\n\nfunc init() { db.RegisterModel(new(ActionRunnerAccess)) }\n",
		"models/actions/table_names.go":  "package actions\n\nfunc (ActionRunnerAccess) TableName() string { return \"runner_access\" }\n",
	})
	extraction := extract(t, root, map[string]any{})
	if got := data(entity(t, extraction, "column:table%3Auser/created_unix"))["field"]; got != "CreatedUnix" {
		t.Errorf("created_unix %v", got)
	}
	if got := data(entity(t, extraction, "table:runner_access"))["tableName"]; got != "TableName()" {
		t.Errorf("runner_access %v", got)
	}
}

// column is a column as the tests compare them: its label, its field and its database type.
type column struct {
	label, field string
	databaseType any
}

// columns are the columns of table, by label.
func columns(extraction map[string]any, table string) []column {
	found := []column{}
	for _, item := range items(extraction, "entities") {
		if d := data(item); item["kind"] == "column" && d["table"] == "table:"+table {
			found = append(found, column{item["label"].(string), d["field"].(string), d["databaseType"]})
		}
	}
	slices.SortFunc(found, func(a, b column) int { return strings.Compare(a.label, b.label) })
	return found
}

func TestAnXormStructFieldIsOneColumnUnlessItExtendsTheTable(t *testing.T) {
	root := scratch(t, "forge/v2", "json", map[string]string{"models/repo/protected_tag.go": `package repo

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
	ID       int64 ` + "`xorm:\"pk autoincr\"`" + `
	RepoID   int64
	TagRules ` + "`xorm:\"'rules' JSON LONGTEXT\"`" + `
	Options  TagOptions ` + "`xorm:\"TEXT JSON\"`" + `
	TagNote
	db.Base ` + "`xorm:\"extends\"`" + `
}

func init() { db.RegisterModel(new(ProtectedTag)) }
`})
	want := []column{
		{"created_unix", "CreatedUnix", nil},
		{"id", "ID", nil},
		{"options", "Options", "TEXT"},
		{"repo_id", "RepoID", nil},
		{"rules", "TagRules", "LONGTEXT"},
		{"tag_note", "TagNote", nil},
		{"updated_unix", "UpdatedUnix", nil},
	}
	if got := columns(extract(t, root, map[string]any{}), "protected_tag"); !reflect.DeepEqual(got, want) {
		t.Errorf("columns %v", got)
	}
}

func TestAGormFieldItsTagTypesIsAColumnNotAnAssociation(t *testing.T) {
	root := scratch(t, "shop", "typed", map[string]string{
		"models/settings.go":     "package models\n\n// StoreSettings keeps copies of a profile, encoded in single columns, so neither is an association.\ntype StoreSettings struct {\n\tID       uint    `gorm:\"primaryKey\"`\n\tContact  Profile `gorm:\"serializer:json\"`\n\tFallback Profile `gorm:\"type:json\"`\n\tOwner    Profile\n}\n",
		"cmd/server/settings.go": "package main\n\nimport (\n\t\"example.com/shop/models\"\n\t\"gorm.io/gorm\"\n)\n\nfunc settings(db *gorm.DB) error { return db.AutoMigrate(&models.StoreSettings{}) }\n",
	})
	// An untagged Profile field is still an association, not a column.
	want := []column{{"contact", "Contact", nil}, {"fallback", "Fallback", "json"}, {"id", "ID", nil}}
	if got := columns(extract(t, root, map[string]any{}), "store_settings"); !reflect.DeepEqual(got, want) {
		t.Errorf("columns %v", got)
	}
}

// forgeMigration is a migration package of the forge's: a package-level and a function-local snapshot of tables the
// models declare, each synced directly.
const forgeMigration = "package v2\n\nimport \"xorm.io/xorm\"\n\ntype actionRunnerGroupV2 struct {\n\tID      int64 `xorm:\"pk autoincr\"`\n\tOwnerID int64 `xorm:\"UNIQUE(owner_name) NOT NULL DEFAULT 0\"`\n\tName    string\n}\n\nfunc (actionRunnerGroupV2) TableName() string { return \"action_runner_group\" }\n\n// AddRunnerGroups creates the runner group tables.\nfunc AddRunnerGroups(x *xorm.Engine) error {\n\ttype ActionRunnerAccess struct {\n\t\tID                  int64 `xorm:\"pk autoincr\"`\n\t\tActionRunnerGroupID int64 `xorm:\"UNIQUE(group_repo) NOT NULL\"`\n\t}\n\treturn x.Sync(new(actionRunnerGroupV2), new(ActionRunnerAccess))\n}\n"

func TestCodeThatListsItsXormModelsReadsDirectSyncsAsSchemaChanges(t *testing.T) {
	root := scratch(t, "forge/v2", "registry", map[string]string{
		"models/migrations/v2/v2.go": forgeMigration,
		// A GORM model beside them, which RegisterModel's list doesn't cover.
		"models/audit.go": "package models\n\nimport \"gorm.io/gorm\"\n\ntype AuditEvent struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n\nfunc migrate(db *gorm.DB) error { return db.AutoMigrate(&AuditEvent{}) }\n",
	})
	extraction := extract(t, root, map[string]any{})
	// RegisterModel lists the xorm models; the migration's Sync of its snapshots adds no table, and AutoMigrate's still
	// does.
	want := []string{"action_runner", "action_runner_access", "action_runner_group", "audit_events", "repository", "star", "user"}
	if got := labels(extraction, "table"); !reflect.DeepEqual(got, want) {
		t.Errorf("tables %v", got)
	}
	metadata := extraction["metadata"].(map[string]any)
	for _, source := range metadata["sources"].([]any) {
		if strings.Contains(source.(string), "migrations") {
			t.Errorf("source %v", source)
		}
	}
	if len(metadata["unresolved"].([]any)) > 0 {
		t.Errorf("unresolved %v", metadata["unresolved"])
	}
}

func TestExcludedPathsAreNotRead(t *testing.T) {
	root := scratch(t, "shop", "exclude", map[string]string{"migrations/0002_add_bio.go": migration})
	everything := extract(t, root, map[string]any{})
	excluded := extract(t, root, map[string]any{"exclude": []any{"exclude/migrations"}})
	// Without a list of models, every AutoMigrate declares one, the migration's snapshot too.
	profiles := func(extraction map[string]any) int {
		count := 0
		for _, table := range labels(extraction, "table") {
			if strings.HasPrefix(table, "profiles") {
				count++
			}
		}
		return count
	}
	if profiles(everything) != 2 || profiles(excluded) != 1 {
		t.Errorf("profiles %d and %d", profiles(everything), profiles(excluded))
	}
	for _, source := range excluded["metadata"].(map[string]any)["sources"].([]any) {
		if strings.HasPrefix(source.(string), "exclude/migrations") {
			t.Errorf("source %v", source)
		}
	}
}

func TestARegisterModelCallKeepsTheListEvenWhenItNamesNoModel(t *testing.T) {
	source := func(registers string) string {
		return "package main\n\nimport \"xorm.io/xorm\"\n\ntype User struct {\n\tID int64 `xorm:\"pk autoincr\"`\n}\n\ntype userV2 struct {\n\tID   int64\n\tName string\n}\n\nfunc (userV2) TableName() string { return \"user\" }\n\nvar models = []any{new(User)}\n\n// RegisterModel's declaration isn't a call to it.\nfunc RegisterModel(beans ...any) {}\n\n" + registers + "\nfunc migrate(x *xorm.Engine) error { return x.Sync(new(userV2)) }\n"
	}
	root := t.TempDir()
	writeFiles(t, root, map[string]string{"main.go": source("")})
	synced := extract(t, root, map[string]any{})
	writeFiles(t, root, map[string]string{"main.go": source("func init() { RegisterModel(models...) }\n")})
	listed := extract(t, root, map[string]any{})
	// Without a list, the Sync declares its model.
	if got := labels(synced, "table"); !reflect.DeepEqual(got, []string{"user"}) {
		t.Errorf("tables %v", got)
	}
	if got := data(entity(t, synced, "table:user"))["struct"]; got != "userV2" {
		t.Errorf("struct %v", got)
	}
	// A list passed as a slice still makes the Sync a schema change; the call it can't read is reported.
	if listed["presence"] != "present" || len(labels(listed, "table")) > 0 {
		t.Errorf("listed %v", listed)
	}
	unresolved := listed["metadata"].(map[string]any)["unresolved"].([]any)[0].(map[string]any)
	if unresolved["reason"] != "calls RegisterModel with no model named as new(T), &T{} or T{}, so its models aren't read" {
		t.Errorf("unresolved %v", unresolved)
	}
}
