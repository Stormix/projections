package goorm_test

// The factories work as their inputs do: a stage made by hand rejects what the definition's inputs reject, and the
// conventions stage applies the rule it's given as the definition's is applied.

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/goorm"
)

const factoriesMain = "package main\n\nimport (\n\t\"example.com/shop/models\"\n\t\"gorm.io/gorm\"\n)\n\nfunc migrate(db *gorm.DB) error {\n\treturn db.AutoMigrate(&models.User{})\n}\n"

const factoriesModels = "package models\n\ntype User struct {\n\tID uint `gorm:\"primaryKey\"`\n}\n"

func TestTheFilesStageRejectsWhatTheInputsReject(t *testing.T) {
	root := t.TempDir()
	for _, given := range []struct {
		paths, exclude []string
		inputs         map[string]any
	}{
		{[]string{}, nil, map[string]any{"paths": []any{}}},
		{[]string{""}, nil, map[string]any{"paths": []any{""}}},
		{[]string{"models", " "}, nil, map[string]any{"paths": []any{"models", " "}}},
		{nil, []string{"cmd", ""}, map[string]any{"exclude": []any{"cmd", ""}}},
	} {
		byHand := goorm.Pipeline{goorm.Files(given.paths, given.exclude), goorm.ModelsStage(), goorm.Conventions(nil), goorm.Entities(true)}
		_, _, failure := run(t, root, map[string]any{}, fixed(byHand))
		_, input := goorm.ReadOptions(given.inputs)
		if failure == nil || input == nil || failure.Error() != input.Error() {
			t.Errorf("%v: %v, not %v", given.inputs, failure, input)
		}
	}
}

func TestASinglePathOrExclusionIsCheckedAsAListOfOneIs(t *testing.T) {
	for _, given := range []struct{ single, list map[string]any }{
		{map[string]any{"paths": ""}, map[string]any{"paths": []any{""}}},
		{map[string]any{"paths": " "}, map[string]any{"paths": []any{" "}}},
		{map[string]any{"exclude": ""}, map[string]any{"exclude": []any{""}}},
	} {
		_, single := goorm.ReadOptions(given.single)
		_, list := goorm.ReadOptions(given.list)
		if single == nil || list == nil || single.Error() != list.Error() {
			t.Errorf("%v: %v, not %v", given.single, single, list)
		}
	}
}

func TestTheConventionsAndEntitiesStagesApplyWhatTheyAreGivenAsTheDefinitions(t *testing.T) {
	root := t.TempDir()
	writeFiles(t, root, map[string]string{"go.mod": shopModule, "cmd/server/main.go": factoriesMain, "models/models.go": factoriesModels})
	inputs := map[string]any{"conventions": map[string]any{"naming": map[string]any{"tables": map[string]any{"prefix": "shop_"}}},
		"inferForeignKeys": false}
	declared, _, err := run(t, root, inputs, goorm.Default)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(canonical(t, declared), "shop_users") {
		t.Errorf("%v", declared)
	}
	rule, problems := goorm.ReadConventions(inputs)
	if len(problems) > 0 {
		t.Fatal(problems)
	}
	byHand := goorm.Pipeline{goorm.Files(nil, nil), goorm.ModelsStage(), goorm.Conventions(rule), goorm.Entities(false)}
	extraction, _, err := run(t, root, map[string]any{}, fixed(byHand))
	if err != nil || canonical(t, extraction) != canonical(t, declared) {
		t.Errorf("by hand: %v, %v", err, extraction)
	}
}

func TestTheConventionsStageRejectsARuleTheDefinitionsNamingRejects(t *testing.T) {
	root := t.TempDir()
	writeFiles(t, root, map[string]string{"main.go": factoriesMain, "models/user.go": factoriesModels})
	long := strings.Repeat("x", 129)
	_, input := goorm.ReadOptions(map[string]any{"conventions": map[string]any{"naming": map[string]any{"tables": map[string]any{"prefix": long}}}})
	byHand := goorm.Default(goorm.DefaultOptions()).Replace(goorm.StageConventions, goorm.Conventions(goorm.DeclaredRule{Prefix: long}))
	_, _, failure := run(t, root, map[string]any{}, fixed(byHand))
	if failure == nil || input == nil || failure.Error() != input.Error() {
		t.Fatalf("%v, not %v", failure, input)
	}
	// Its summary is the built-in's own words; the problems are its first error.
	var failed *extractor.Failed
	if !errors.As(failure, &failed) || failed.Summary != "inputs.conventions isn't valid: fix the convention the first error names" ||
		!strings.HasPrefix(failed.First.Message, "/inputs/conventions/naming/tables/prefix: ") {
		t.Errorf("%v", failure)
	}
	appended := append(goorm.Default(goorm.DefaultOptions()), goorm.TablePrefix("", long, goorm.KeepCase))
	_, _, failure = run(t, root, map[string]any{}, fixed(appended))
	if failure == nil || !strings.Contains(failure.Error(), "Expected text of at most 128 characters") {
		t.Errorf("%v", failure)
	}
}

func TestInvalidInputsFailAsTheBuiltInsBridgeFailsThem(t *testing.T) {
	// The crate that runs this program checks the same inputs before it runs Go, with the same messages
	// (go-orm-schema/src/tests.rs pins them too).
	for inputs, want := range map[string]string{
		`{"paths": ["models", " "]}`: "inputs.paths isn't a list of paths: name each directory or file, relative to the project. First: inputs.paths must be a nonempty string without NULs",
		`{"exclude": 7}`:             "inputs.exclude isn't a list of paths: name each directory or file, relative to the project. First: inputs.exclude must be an array",
		`{"paths": [""]}`:            "inputs.paths isn't a list of paths: name each directory or file, relative to the project. First: inputs.paths must be a nonempty string without NULs",
	} {
		var given map[string]any
		if err := json.Unmarshal([]byte(inputs), &given); err != nil {
			t.Fatal(err)
		}
		if _, err := goorm.ReadOptions(given); err == nil || err.Error() != want {
			t.Errorf("%s: %v", inputs, err)
		}
	}
}
