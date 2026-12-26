package goorm

import (
	"reflect"
	"testing"
)

func TestStringsCommentsAndLines(t *testing.T) {
	found := tokenize("type A struct { // a comment\n\tID int64 `xorm:\"pk autoincr\"` /* more */\n}\n")
	if !found[0].isIdent("type") {
		t.Errorf("first %v", found[0])
	}
	newlines, tag := 0, token{}
	for _, current := range found {
		if current.kind == kindNewline {
			newlines++
		}
		if current.kind == kindStr && tag.text == "" {
			tag = current
		}
	}
	if tag.text != "xorm:\"pk autoincr\"" || tag.line != 2 || newlines != 3 {
		t.Errorf("tag %v, %d newlines", tag, newlines)
	}
}

func TestInterpretedStringsAreUnquoted(t *testing.T) {
	for given, want := range map[string]string{
		`gorm:\"primaryKey\"`:      "gorm:\"primaryKey\"",
		`user\u005fid\x41\101\n`:   "user_idAA\n",
		`keep \q as is`:            `keep \q as is`,
		`\x4`:                      `\x4`,
		`\x+4`:                     "\x04",
		`a surrogate \uD800 stays`: `a surrogate \uD800 stays`,
	} {
		if got := unquote(given); got != want {
			t.Errorf("%q is %q, not %q", given, got, want)
		}
	}
}

// proven is source read as path, with its calls made on an ORM kept.
func proven(path, source string) File {
	files := []File{Read(path, source)}
	prove(files, nil)
	return files[0]
}

func TestDeclarationsOfRegisterModelAreNotCalls(t *testing.T) {
	file := proven("main.go", "package main\n\nimport \"xorm.io/xorm\"\n\nvar x *xorm.Engine\n\nvar registry interface {\n\tRegisterModel(beans ...any)\n}\n\nfunc RegisterModel(beans ...any) {}\n\nfunc (r *Registry) RegisterModel(beans ...any) {}\n\nfunc init() { x.Sync(new(User)) }\n")
	if file.ListsModels() || len(file.Registrations) != 1 || file.Registrations[0].Name != "User" {
		t.Errorf("%+v", file.Registrations)
	}
	called := proven("main.go", "package main\n\nimport \"xorm.io/xorm\"\n\nfunc RegisterModel(beans ...any) {}\n\nfunc init() { RegisterModel(models...) }\n")
	if !called.ListsModels() || !reflect.DeepEqual(called.UnnamedRegistries, []int{7}) {
		t.Errorf("%+v", called.UnnamedRegistries)
	}
}

func TestBareLiteralsRegisterAndNestedOnesDoNot(t *testing.T) {
	file := proven("main.go", "package main\n\nimport (\n\t\"gorm.io/gorm\"\n\t\"xorm.io/xorm\"\n)\n\nfunc migrate(db *gorm.DB, x *xorm.Engine) {\n\tdb.AutoMigrate(User{}, models.Order{}, &Cart{Cache: &Cache{}})\n\tx.SetTableMapper(names.SameMapper{})\n\tx.SetColumnMapper(names.GonicMapper{})\n\tcache.SetMapper(names.SameMapper{})\n}\n")
	var names [][2]string
	for _, registration := range file.Registrations {
		names = append(names, [2]string{registration.Qualifier, registration.Name})
	}
	if !reflect.DeepEqual(names, [][2]string{{"", "User"}, {"models", "Order"}, {"", "Cart"}}) {
		t.Errorf("%v", names)
	}
	// A mapper set on anything but an xorm value is someone else's.
	if !reflect.DeepEqual(file.Mappers, []MapperCall{{MapperTables, "SameMapper"}, {MapperColumns, "GonicMapper"}}) {
		t.Errorf("%v", file.Mappers)
	}
}

func TestSingularTablesOnlyInGormsNamingStrategy(t *testing.T) {
	gorm := "package main\n\nimport \"gorm.io/gorm/schema\"\n\nvar config = gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: \"t_\", SingularTable: true}}\n"
	nested := "package main\n\nimport \"gorm.io/gorm/schema\"\n\nvar config = schema.NamingStrategy{TablePrefix: prefix(Options{SingularTable: true}), SingularTable: false}\n"
	other := "package main\n\nimport \"example.com/app/schema\"\n\nvar config = schema.NamingStrategy{SingularTable: true}\nvar options = Options{SingularTable: true}\n"
	if !Read("main.go", gorm).SingularTables || Read("main.go", nested).SingularTables || Read("main.go", other).SingularTables {
		t.Error("SingularTable counts only in GORM's schema.NamingStrategy literal")
	}
}

func TestStructsTagsTableNamesAndRegistrations(t *testing.T) {
	file := Read("models/actions/runner_group.go", `package actions

import (
	"context"

	repo_model "code.gitea.io/gitea/models/repo"
	"code.gitea.io/gitea/models/db"
)

type (
	// ActionRunnerGroup groups runners.
	ActionRunnerGroup struct {
		ID        int64  `+"`xorm:\"pk autoincr\"`"+`
		OwnerID   int64  `+"`xorm:\"UNIQUE(owner_name) NOT NULL DEFAULT 0\"`"+`
		Name, LowerName string
		Repo      *repo_model.Repository `+"`xorm:\"-\"`"+`
		db.Base   `+"`xorm:\"extends\"`"+`
		Labels    map[string]struct{ A int }
	}
	Kind int
)

func (ActionRunnerGroup) TableName() string { return "action_runner_group" }

func (g *ActionRunnerGroup) Other() string { return "x" }

func init() {
	db.RegisterModel(new(ActionRunnerGroup))
	db.RegisterModel(new(repo_model.Repository), &Kind{})
	x.SetMapper(names.GonicMapper{})
}
`)
	if file.Directory != "models/actions" || file.Imports["repo_model"] != "code.gitea.io/gitea/models/repo" ||
		file.Imports["db"] != "code.gitea.io/gitea/models/db" {
		t.Errorf("%+v", file)
	}
	group := file.Structs[0]
	want := []Field{
		{Names: []string{"ID"}, Type: "int64", Tag: "xorm:\"pk autoincr\"", Line: 13},
		{Names: []string{"OwnerID"}, Type: "int64", Tag: "xorm:\"UNIQUE(owner_name) NOT NULL DEFAULT 0\"", Line: 14},
		{Names: []string{"Name", "LowerName"}, Type: "string", Line: 15},
		{Names: []string{"Repo"}, Type: "*repo_model.Repository", Tag: "xorm:\"-\"", Line: 16},
		{Names: []string{}, Type: "db.Base", Tag: "xorm:\"extends\"", Line: 17},
		{Names: []string{"Labels"}, Type: "map[string]struct{A int}", Line: 18},
	}
	if group.Name != "ActionRunnerGroup" || !reflect.DeepEqual(group.Fields, want) {
		t.Errorf("%+v", group)
	}
	if file.TableNames["ActionRunnerGroup"].Table != "action_runner_group" {
		t.Errorf("%+v", file.TableNames)
	}
	// The calls read, each with what it's called on; which are made on the ORM is decided across files.
	var names [][2]string
	for _, found := range file.calls {
		for _, registration := range found.models {
			names = append(names, [2]string{registration.Qualifier, registration.Name})
		}
	}
	if !reflect.DeepEqual(names, [][2]string{{"", "ActionRunnerGroup"}, {"repo_model", "Repository"}, {"", "Kind"}}) {
		t.Errorf("%v", names)
	}
	if !reflect.DeepEqual(file.calls[0].receiver, []step{{"db", false}}) {
		t.Errorf("%+v", file.calls[0])
	}
	if !reflect.DeepEqual(file.calls[2].mappers, []MapperCall{{MapperBoth, "GonicMapper"}}) {
		t.Errorf("%v", file.calls[2].mappers)
	}
	if len(file.Registrations) > 0 || len(file.Mappers) > 0 {
		t.Errorf("unproven: %v, %v", file.Registrations, file.Mappers)
	}
}

func TestApplicationSourcesLeaveOutTestsAndDependencies(t *testing.T) {
	for path, want := range map[string]bool{
		"models/actions/runner_group.go":      true,
		"models/actions/runner_group_test.go": false,
		"vendor/xorm.io/xorm/engine.go":       false,
		"models/testdata/fixture.go":          false,
		"README.md":                           false,
	} {
		if applicationSource(path) != want {
			t.Errorf("%s", path)
		}
	}
}
