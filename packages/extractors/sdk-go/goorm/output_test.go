package goorm_test

// The built-in's output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and input,
// so a change to how it is built can prove its output unchanged. The goldens hold the items in the order the reader
// draws them; the program writes them in the Engine's order (UTF-16 code units of their IDs), the order every stored
// extraction has, so both are compared in that order.

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/goorm"
)

// settings are GORM models beside the shop's that exercise what it doesn't: a field encoded in one column by its tag's
// serializer or type, an embedded struct, a TableName() in another file, a many-to-many join table, a pointer
// association, an explicit foreign key and references, and a snapshot an excluded migration syncs.
const settings = "package models\n\nimport \"time\"\n\n// Audit is embedded in the models that keep who changed them.\ntype Audit struct {\n\tChangedBy uint\n\tChangedAt time.Time `gorm:\"index\"`\n}\n\n// StoreSettings keeps copies of a profile, encoded in single columns, so neither is an association.\ntype StoreSettings struct {\n\tID       uint    `gorm:\"primaryKey\"`\n\tContact  Profile `gorm:\"serializer:json\"`\n\tFallback Profile `gorm:\"type:json\"`\n\tAudit\n}\n\n// Coupon is a discount, its table named in coupons.go.\ntype Coupon struct {\n\tCode      string `gorm:\"primaryKey;size:32\"`\n\tPercent   int    `gorm:\"check:percent > 0\"`\n\tOrders    []Order `gorm:\"many2many:order_coupons\"`\n\tIssuerID  *uint\n\tIssuer    *Customer `gorm:\"foreignKey:IssuerID;references:ID\"`\n}\n"

const coupons = "package models\n\nfunc (Coupon) TableName() string { return \"discount_coupons\" }\n"

const register = "package main\n\nimport (\n\t\"example.com/shop/models\"\n\t\"other.com/billing\"\n\t\"gorm.io/gorm\"\n)\n\nfunc settings(db *gorm.DB) error {\n\treturn db.AutoMigrate(&models.StoreSettings{}, &models.Coupon{}, &billing.Invoice{})\n}\n"

const migration = "package migrations\n\nimport \"gorm.io/gorm\"\n\nfunc AddBio(tx *gorm.DB) error {\n\ttype Profile struct {\n\t\tID  uint `gorm:\"primaryKey\"`\n\t\tBio string\n\t}\n\treturn tx.AutoMigrate(&Profile{})\n}\n"

// listedModels is an xorm application that lists its models, with a mapper of its own and a migration that syncs a
// snapshot.
const listedModels = "package main\n\nimport (\n\t\"xorm.io/xorm\"\n\t\"xorm.io/xorm/names\"\n)\n\ntype User struct {\n\tID     int64  `xorm:\"pk autoincr\"`\n\tTeamID int64  `xorm:\"index\"`\n\tName   string `xorm:\"varchar(64) notnull unique\"`\n}\n\ntype Team struct {\n\tID   int64 `xorm:\"pk autoincr\"`\n\tName string\n}\n\ntype userV2 struct {\n\tID   int64\n\tName string\n}\n\nfunc (userV2) TableName() string { return \"user\" }\n\nfunc RegisterModel(beans ...any) {}\n\nfunc init() { RegisterModel(new(User), new(Team)) }\n\nfunc engine(x *xorm.Engine) error {\n\tx.SetTableMapper(names.SameMapper{})\n\treturn x.Sync(new(userV2))\n}\n"

// engineOrder is the extraction with its items in the Engine's order, each item as canonical JSON.
func engineOrder(t *testing.T, extraction map[string]any) map[string]any {
	t.Helper()
	ordered := map[string]any{}
	for key, value := range extraction {
		ordered[key] = value
	}
	for _, kind := range []string{"entities", "relationships"} {
		list := items(extraction, kind)
		slices.SortStableFunc(list, func(a, b map[string]any) int { return extractor.CompareUTF16(a["id"].(string), b["id"].(string)) })
		texts := make([]any, len(list))
		for i, item := range list {
			texts[i] = canonical(t, item)
		}
		ordered[kind] = texts
	}
	return ordered
}

// failureText is a failure as the reader's goldens hold it: its summary, then its first error.
func failureText(err error) string {
	return err.Error() + "\n"
}

// check pins what extracting root with inputs writes: the extraction as goldens/<name>.json (or the failure as
// <name>.txt), and its diagnostics as <name>.diagnostics.txt when it has any.
func check(t *testing.T, name, root string, inputs map[string]any) {
	t.Helper()
	goldens := filepath.Join(fixtures, "goldens")
	extraction, diagnostics, err := run(t, root, inputs, goorm.Default)
	if err != nil {
		expected, readErr := os.ReadFile(filepath.Join(goldens, name+".txt"))
		if readErr != nil {
			t.Fatalf("%s failed: %v", name, err)
		}
		var failed *extractor.Failed
		if text := failureText(err); !errors.As(err, &failed) || text != string(expected) {
			t.Errorf("%s fails differently:\n%s", name, text)
		}
	} else {
		text, readErr := os.ReadFile(filepath.Join(goldens, name+".json"))
		if readErr != nil {
			t.Fatal(readErr)
		}
		expected := decode(t, text)
		if got, want := canonical(t, engineOrder(t, extraction)), canonical(t, engineOrder(t, expected)); got != want {
			pretty, _ := json.MarshalIndent(extraction, "", "  ")
			t.Errorf("%s differs from its golden:\n%s", name, pretty)
		}
	}
	file := filepath.Join(goldens, name+".diagnostics.txt")
	expected, readErr := os.ReadFile(file)
	if readErr != nil && !os.IsNotExist(readErr) {
		t.Fatal(readErr)
	}
	if string(expected) != diagnostics {
		t.Errorf("%s writes diagnostics %q, not %q", name, diagnostics, expected)
	}
}

func TestOutputIsPinned(t *testing.T) {
	for _, fixture := range []struct{ name, path string }{{"forge-v1", "forge/v1"}, {"forge-v2", "forge/v2"}, {"shop", "shop"}} {
		check(t, fixture.name, copyFixture(t, fixture.path), map[string]any{})
	}
	forge := copyFixture(t, "forge/v2")
	check(t, "forge-v2-declared-keys", forge, map[string]any{"inferForeignKeys": false})
	check(t, "forge-v2-models", forge, map[string]any{"paths": []any{"models"}})
	check(t, "forge-v2-invalid-infer", forge, map[string]any{"inferForeignKeys": "yes"})
	check(t, "forge-v2-paths-none", forge, map[string]any{"paths": []any{}})

	shop := copyFixture(t, "shop")
	writeFiles(t, shop, map[string]string{
		"models/settings.go":           settings,
		"models/coupons.go":            coupons,
		"cmd/server/settings.go":       register,
		"migrations/0002_add_bio.go":   migration,
		"vendor/gorm.io/gorm/model.go": "package gorm\n\ntype Model struct{}\n",
		"models/models_test.go":        "package models\n\nfunc migrateTest(db *gorm.DB) { db.AutoMigrate(&Customer{}) }\n",
	})
	check(t, "shop-mixed", shop, map[string]any{})
	check(t, "shop-mixed-excluded", shop, map[string]any{"exclude": "migrations"})
	check(t, "shop-mixed-path", shop, map[string]any{"paths": "./models", "exclude": []any{"migrations", "cmd"}})

	listed := t.TempDir()
	writeFiles(t, listed, map[string]string{"main.go": listedModels})
	check(t, "listed", listed, map[string]any{})

	empty := t.TempDir()
	writeFiles(t, empty, map[string]string{"main.go": "package main\n\nfunc main() {}\n"})
	check(t, "absent", empty, map[string]any{})
}
