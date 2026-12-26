package goorm_test

// The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's naming convention composed on
// top of the built-in's default composition, through the public library alone, without changing the built-in. Its
// stage is the example README.md's "Extending" section shows.
//
// It is also the equivalence test of the built-in's conventions (docs/contracts/conventions.md): the naming convention
// in a definition gives the same extraction as the hand-written stage it stands for, and as the stage the library
// exports for it.

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/goorm"
)

const shopModule = "module example.com/shop\n\ngo 1.22\n"

const shopMain = `package main

import (
	"example.com/shop/models"
	"gorm.io/gorm"
)

func migrate(db *gorm.DB) error {
	return db.AutoMigrate(&models.Customer{}, &models.Order{}, &models.AuditEntry{})
}
`

const shopModels = "package models\n\n// Customer places orders.\ntype Customer struct {\n\tID    uint   `gorm:\"primaryKey\"`\n\tEmail string `gorm:\"uniqueIndex\"`\n}\n\n// Order is a customer's purchase.\ntype Order struct {\n\tID         uint `gorm:\"primaryKey\"`\n\tCustomerID uint `gorm:\"index\"`\n\tCustomer   Customer\n}\n\n// AuditEntry is named by its TableName, which the naming strategy leaves alone.\ntype AuditEntry struct {\n\tID      uint `gorm:\"primaryKey\"`\n\tOrderID uint\n}\n\nfunc (AuditEntry) TableName() string { return \"audit_log\" }\n"

// tablePrefix is the team's convention: GORM's NamingStrategy{TablePrefix: "shop_"}, so every table the ORM names is
// prefixed.
func tablePrefix() goorm.Stage {
	return goorm.Stage{Name: "table-prefix", Run: func(database *goorm.Database) error {
		for i := range database.Models {
			if !database.Models[i].Named {
				database.Models[i].Table = "shop_" + database.Models[i].Table
			}
		}
		return nil
	}}
}

// compose is the convention on top of the built-in.
func compose(options goorm.Options) goorm.Pipeline {
	return goorm.Default(options).After(goorm.StageModels, tablePrefix())
}

// shop is the files of the shop the conventions are checked on.
func shop() map[string]string {
	return map[string]string{"go.mod": shopModule, "cmd/server/main.go": shopMain, "models/models.go": shopModels}
}

// extractionOf is the extraction compose makes of an application of files, for a definition with inputs, as JSON.
func extractionOf(t *testing.T, files map[string]string, compose func(goorm.Options) goorm.Pipeline, inputs map[string]any) string {
	t.Helper()
	root := t.TempDir()
	writeFiles(t, root, files)
	extraction, _, err := run(t, root, inputs, compose)
	if err != nil {
		t.Fatal(err)
	}
	return canonical(t, extraction)
}

// fixed is a composition that is pipeline whatever the options.
func fixed(pipeline goorm.Pipeline) func(goorm.Options) goorm.Pipeline {
	return func(goorm.Options) goorm.Pipeline { return pipeline }
}

// renamed is an extraction's text with each of the built-in's table names renamed, as text.
func renamed(extraction string, rename ...string) string {
	return strings.NewReplacer(rename...).Replace(extraction)
}

// inEngineOrder is an extraction, as JSON, with its items in the Engine's order, as JSON: renaming items can move them.
func inEngineOrder(t *testing.T, extraction string) string {
	t.Helper()
	return canonical(t, engineOrder(t, decode(t, []byte(extraction))))
}

// tables are the tables an extraction, as JSON, draws, by label.
func tables(t *testing.T, extraction string) []string {
	t.Helper()
	return labels(decode(t, []byte(extraction)), "table")
}

func TestATeamsNamingStrategyComposesOnTheDefault(t *testing.T) {
	builtIn := extractionOf(t, shop(), goorm.Default, map[string]any{})
	extended := extractionOf(t, shop(), compose, map[string]any{})
	if got := tables(t, builtIn); !reflect.DeepEqual(got, []string{"audit_log", "customers", "orders"}) {
		t.Errorf("built-in tables %v", got)
	}
	if got := tables(t, extended); !reflect.DeepEqual(got, []string{"audit_log", "shop_customers", "shop_orders"}) {
		t.Errorf("extended tables %v", got)
	}
	// Everything else is as the built-in draws it, foreign keys included (the order's declared one, and the audit
	// entry's order_id still inferred to the renamed orders): the extension only renamed the tables the ORM named.
	expected := renamed(builtIn, "customers", "shop_customers", "orders", "shop_orders")
	if inEngineOrder(t, expected) != inEngineOrder(t, extended) {
		t.Errorf("the extension changed more than the names:\n%s", extended)
	}
}

func TestAnInferredForeignKeyKeepsItsTableWhenTwoModelsShareAName(t *testing.T) {
	files := map[string]string{
		"go.mod":             shopModule,
		"cmd/server/main.go": "package main\n\nimport (\n\t\"example.com/shop/billing\"\n\t\"example.com/shop/models\"\n\t\"gorm.io/gorm\"\n)\n\nfunc migrate(db *gorm.DB) error {\n\treturn db.AutoMigrate(&models.User{}, &billing.User{}, &models.Post{})\n}\n",
		"models/models.go":   "package models\n\ntype User struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n\ntype Post struct {\n\tID     uint `gorm:\"primaryKey\"`\n\tUserID uint\n}\n",
		"billing/billing.go": "package billing\n\ntype User struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n",
	}
	builtIn := extractionOf(t, files, goorm.Default, map[string]any{})
	extended := extractionOf(t, files, compose, map[string]any{})
	if !strings.Contains(builtIn, `"inferred":true`) {
		t.Errorf("no inferred key: %s", builtIn)
	}
	expected := renamed(builtIn, "users", "shop_users", "posts", "shop_posts")
	if inEngineOrder(t, expected) != inEngineOrder(t, extended) {
		t.Errorf("the extension changed more than the names:\n%s", extended)
	}
}

// failure is how composing goes wrong on an empty revision.
func failure(t *testing.T, compose func(goorm.Options) goorm.Pipeline) string {
	t.Helper()
	_, _, err := run(t, t.TempDir(), map[string]any{}, compose)
	if err == nil {
		t.Fatal("the composition didn't fail")
	}
	return err.Error()
}

func TestACompositionNamingAStageItLacksFails(t *testing.T) {
	err := failure(t, fixed(goorm.Default(goorm.DefaultOptions()).After("tables", tablePrefix())))
	if !strings.Contains(err, "a stage after `tables`") ||
		!strings.Contains(err, "go-orm-schema/files, go-orm-schema/models, go-orm-schema/conventions, go-orm-schema/entities") {
		t.Error(err)
	}
}

func TestAMissingStageFailsTheCompositionBeforeAnEarlierStageThatFails(t *testing.T) {
	fails := goorm.Stage{Name: "fails", Run: func(*goorm.Database) error { return errors.New("an earlier stage failed") }}
	err := failure(t, fixed(goorm.Default(goorm.DefaultOptions()).Before(goorm.StageFiles, fails).After("tables", tablePrefix())))
	if !strings.Contains(err, "a stage after `tables`, which it doesn't have") {
		t.Error(err)
	}
}

func TestTheFirstMissingStageIsReportedAndCannotBeLeftOut(t *testing.T) {
	composition := func() goorm.Pipeline {
		return goorm.Default(goorm.DefaultOptions()).
			Replace("nope", goorm.Stage{Name: "mine", Run: func(*goorm.Database) error { return nil }}).
			Without("missing nope").
			Before("also-nope")
	}
	checked := composition().Check()
	if checked == nil {
		t.Fatal("the composition checks")
	}
	for _, err := range []string{checked.Error(), failure(t, fixed(composition()))} {
		if !strings.Contains(err, "a stage in place of `nope`, which it doesn't have") || strings.Contains(err, "missing nope") {
			t.Error(err)
		}
	}
}

// drawn is the shop's entities and relationships compose draws for a definition with inputs.
func drawn(t *testing.T, compose func(goorm.Options) goorm.Pipeline, inputs map[string]any) string {
	t.Helper()
	extraction := decode(t, []byte(extractionOf(t, shop(), compose, inputs)))
	return canonical(t, map[string]any{"entities": extraction["entities"], "relationships": extraction["relationships"]})
}

func TestTheNamingConventionGivesTheExtractionOfTheStageItStandsFor(t *testing.T) {
	handWritten := drawn(t, compose, map[string]any{})
	convention := map[string]any{"conventions": map[string]any{"naming": map[string]any{"tables": map[string]any{"prefix": "shop_"}}}}
	if drawn(t, goorm.Default, convention) != handWritten {
		t.Error("the convention draws differently from the stage it stands for")
	}
	// And of the stage the library exports for it, composed in code.
	exported := goorm.Default(goorm.DefaultOptions()).After(goorm.StageModels, goorm.TablePrefix("shop_", "", goorm.KeepCase))
	if drawn(t, fixed(exported), map[string]any{}) != handWritten {
		t.Error("the exported stage draws differently from the stage it stands for")
	}
}

func TestWithoutConventionsTheExtractionIsTheBuiltIns(t *testing.T) {
	without := extractionOf(t, shop(), fixed(goorm.Default(goorm.DefaultOptions()).Without(goorm.StageConventions)), map[string]any{})
	if extractionOf(t, shop(), goorm.Default, map[string]any{}) != without {
		t.Error("the conventions stage changes an extraction without conventions")
	}
	empty := map[string]any{"conventions": map[string]any{"naming": map[string]any{}}}
	if drawn(t, goorm.Default, empty) != drawn(t, goorm.Default, map[string]any{}) {
		t.Error("an empty naming section changes the extraction")
	}
}

func TestANamingConventionThatIsntOneFailsToLoadNamingIt(t *testing.T) {
	problems := goorm.CheckConventions(map[string]any{"conventions": map[string]any{
		"naming": map[string]any{"columns": map[string]any{"case": "snake"}, "tables": map[string]any{"case": "kebab"}},
		"fields": map[string]any{},
	}})
	found := func(pointer, part string) bool {
		for _, problem := range problems {
			if problem.Pointer == pointer && strings.Contains(problem.Message, part) {
				return true
			}
		}
		return false
	}
	if !found("/inputs/conventions/naming/columns", "tables only") || !found("/inputs/conventions/naming/tables/case", "") ||
		!found("/inputs/conventions/fields", "its conventions are `naming`") {
		t.Errorf("%v", problems)
	}
}

func TestANamingHookIsRefusedPointingAtAStage(t *testing.T) {
	problems := goorm.CheckConventions(map[string]any{"conventions": map[string]any{
		"naming": map[string]any{"tables": map[string]any{"name": "'sales_' + name"}},
	}})
	if len(problems) != 1 || problems[0].Pointer != "/inputs/conventions/naming/tables/name" ||
		!strings.Contains(problems[0].Message, "use a stage in your own extractor") {
		t.Errorf("%v", problems)
	}
}

// renamedUsers are a shop's models whose names a convention may make another's: User, ShopUser, and a Post that
// refers to ShopUser by its column's name.
func renamedUsers() map[string]string {
	return map[string]string{
		"go.mod":             shopModule,
		"cmd/server/main.go": "package main\n\nimport (\n\t\"example.com/shop/models\"\n\t\"gorm.io/gorm\"\n)\n\nfunc migrate(db *gorm.DB) error {\n\treturn db.AutoMigrate(&models.User{}, &models.ShopUser{}, &models.Post{})\n}\n",
		"models/models.go":   "package models\n\ntype User struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n\ntype ShopUser struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n\ntype Post struct {\n\tID         uint `gorm:\"primaryKey\"`\n\tShopUserID uint\n}\n",
	}
}

// referenced are the tables the extraction's foreign keys reference, and the table labelled label's ID.
func referenced(t *testing.T, extraction map[string]any) []any {
	t.Helper()
	targets := []any{}
	for _, relationship := range items(extraction, "relationships") {
		if relationship["kind"] == "references" {
			targets = append(targets, relationship["to"])
		}
	}
	return targets
}

// tableID is the ID of the extraction's table labelled label.
func tableID(t *testing.T, extraction map[string]any, label string) any {
	t.Helper()
	for _, item := range items(extraction, "entities") {
		if item["kind"] == "table" && item["label"] == label {
			return item["id"]
		}
	}
	t.Fatalf("no table %s", label)
	return nil
}

func TestARenamedTableDoesntTakeAnotherTablesInferredForeignKeys(t *testing.T) {
	// User becomes shop_users, the name ShopUser was given; a post's shop_user_id is still ShopUser's.
	inputs := map[string]any{"conventions": map[string]any{"naming": map[string]any{"tables": map[string]any{"prefix": "shop_"}}}}
	extraction := decode(t, []byte(extractionOf(t, renamedUsers(), goorm.Default, inputs)))
	if got, want := referenced(t, extraction), []any{tableID(t, extraction, "shop_shop_users")}; !reflect.DeepEqual(got, want) {
		t.Errorf("references %v, not %v", got, want)
	}
}

// renameUser is a naming function of a team's own, in Go: User's table is shop_user, and every other is the ORM's.
type renameUser struct{}

func (renameUser) Check(string) goorm.Problems { return nil }

func (renameUser) Apply(logical, name string) string {
	if logical == "User" {
		return "shop_user"
	}
	return name
}

func TestARenamedTableDoesntTakeAnotherTablesPluralName(t *testing.T) {
	// A rule renames User to shop_user, the singular of the name ShopUser was given: shop_user_id is still ShopUser's,
	// whose given name is its plural.
	stages := goorm.Default(goorm.DefaultOptions()).Replace(goorm.StageConventions, goorm.Conventions(renameUser{}))
	extraction := decode(t, []byte(extractionOf(t, renamedUsers(), fixed(stages), map[string]any{})))
	if got, want := referenced(t, extraction), []any{tableID(t, extraction, "shop_users")}; !reflect.DeepEqual(got, want) {
		t.Errorf("references %v, not %v", got, want)
	}
}

func TestATableNamedBeyondASCIIIsFoundByItsName(t *testing.T) {
	files := map[string]string{
		"go.mod":             shopModule,
		"cmd/server/main.go": "package main\n\nimport (\n\t\"example.com/shop/models\"\n\t\"gorm.io/gorm\"\n)\n\nfunc migrate(db *gorm.DB) error {\n\treturn db.AutoMigrate(&models.Village{}, &models.Farm{})\n}\n",
		"models/models.go":   "package models\n\ntype Village struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n\nfunc (Village) TableName() string { return \"köy\" }\n\ntype Farm struct {\n\tID    uint `gorm:\"primaryKey\"`\n\tKoyID uint `gorm:\"column:köy_id\"`\n}\n",
	}
	extraction := decode(t, []byte(extractionOf(t, files, goorm.Default, map[string]any{})))
	if got := referenced(t, extraction); !reflect.DeepEqual(got, []any{"table:k%C3%B6y"}) {
		t.Errorf("references %v", got)
	}
}

func TestADeclaredPathTheRevisionLacksIsMissingBesideOneItHas(t *testing.T) {
	inputs := map[string]any{"paths": []any{"models", "./server/models/"}}
	extraction := decode(t, []byte(extractionOf(t, renamedUsers(), goorm.Default, inputs)))
	if got := extraction["missingInputs"]; !reflect.DeepEqual(got, []any{"server/models"}) {
		t.Errorf("missingInputs %v", got)
	}
	if extraction["presence"] != "present" {
		t.Errorf("presence %v", extraction["presence"])
	}
}

func TestAnApplicationThatRegistersOnlyThroughAHouseWrapperIsPresentWithItsExtension(t *testing.T) {
	files := map[string]string{
		"go.mod":             shopModule,
		"cmd/server/main.go": "package main\n\nimport \"example.com/shop/models\"\n\nfunc migrate() error {\n\treturn store.Register(&models.User{})\n}\n",
		"models/models.go":   "package models\n\ntype User struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n",
	}
	// The house wrapper's registrations, which the reader doesn't know: GORM's, as the team's stage adds them.
	wrapper := goorm.Stage{Name: "house-wrapper", Run: func(database *goorm.Database) error {
		for i := range database.Sources {
			if database.Sources[i].Path == "cmd/server/main.go" {
				database.Sources[i].Registrations = append(database.Sources[i].Registrations,
					goorm.Registration{Qualifier: "models", Name: "User", ORM: goorm.Gorm, Line: 6})
			}
		}
		return nil
	}}
	compose := func(options goorm.Options) goorm.Pipeline {
		return goorm.Default(options).After(goorm.StageFiles, wrapper)
	}
	extraction := decode(t, []byte(extractionOf(t, files, compose, map[string]any{})))
	if extraction["presence"] == "absent" || len(extraction["entities"].([]any)) == 0 {
		t.Errorf("presence %v, entities %v", extraction["presence"], extraction["entities"])
	}
	// Without the extension, the revision registers no models the reader knows: absent, with no items.
	plain := decode(t, []byte(extractionOf(t, files, goorm.Default, map[string]any{})))
	if plain["presence"] != "absent" {
		t.Errorf("presence %v", plain["presence"])
	}
}
