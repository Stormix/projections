package goorm

import (
	"reflect"
	"slices"
	"testing"
)

// at is the index of the first identifier named name.
func at(tokens []token, name string) int {
	return slices.IndexFunc(tokens, func(found token) bool { return found.isIdent(name) })
}

func steps(names ...any) []step {
	var found []step
	for index := 0; index < len(names); index += 2 {
		found = append(found, step{names[index].(string), names[index+1].(bool)})
	}
	return found
}

// blocks is the block each identifier named one of names is in, visiting source.
func blocks(source string, names ...string) (map[string]int, *scopes) {
	tokens := tokenize(source)
	visited := newScopes()
	found := map[string]int{}
	for index := range tokens {
		visited.visit(tokens, index)
		if name := tokens[index].ident(); slices.Contains(names, name) {
			if _, ok := found[name]; !ok {
				found[name] = visited.current
			}
		}
	}
	return found, visited
}

func TestFunctionBodiesAndFunctionTypes(t *testing.T) {
	tokens := tokenize("func f(cb func(int) error) (db *gorm.DB, err error) {}\nfunc (s *Store) Get[T any]() map[string]T {}\nvar g func() error\nfunc h() interface{} {}\nfunc k(db *gorm.DB) func(c *Context) (int, error) {}\nfunc w(e *Cache) <-chan error {}\n")
	var lines []int
	for index, found := range tokens {
		if !found.isIdent("func") {
			continue
		}
		if brace, ok := functionBody(tokens, index); ok {
			lines = append(lines, tokens[brace].line)
		} else {
			lines = append(lines, 0)
		}
	}
	if !reflect.DeepEqual(lines, []int{1, 0, 2, 0, 4, 5, 5, 6}) {
		t.Errorf("%v", lines)
	}
}

func TestStatementsAndClausesAreBlocks(t *testing.T) {
	scope, visited := blocks("func f() {\n\tfor _, db := range []*T{p, q} {\n\t}\n\tswitch x := y; x {\n\tcase 1:\n\t\ta := 1\n\tcase 2:\n\t\tb := 2\n\t}\n\tc := 3\n}\n", "db", "x", "a", "b", "c")
	// The function's block, the range statement's, the switch's, its body's and each clause's.
	parent := func(block int) int { return visited.parents[block] }
	if scope["c"] != 0 || parent(scope["db"]) != 0 || parent(scope["x"]) != 0 || parent(parent(scope["a"])) != scope["x"] ||
		parent(scope["a"]) != parent(scope["b"]) || scope["a"] == scope["b"] {
		t.Errorf("%v %v", scope, visited.parents)
	}
}

func TestAnIfsInitializerIsItsBranches(t *testing.T) {
	scope, visited := blocks("func f() {\n\tif d := (T{}); d > (U{}) {\n\t\tp := 1\n\t} else if e := 2; e > 0 {\n\t\tq := 1\n\t} else {\n\t\tr := 1\n\t}\n\tc := 3\n}\n", "d", "e", "p", "q", "r", "c")
	parent := func(name string) int { return visited.parents[scope[name]] }
	if scope["c"] != 0 || parent("d") != 0 || parent("p") != scope["d"] || parent("e") != scope["d"] ||
		parent("q") != scope["e"] || parent("r") != scope["e"] {
		t.Errorf("%v %v", scope, visited.parents)
	}
}

func TestReceiversAreReadBackThroughSelectorsAndCalls(t *testing.T) {
	tokens := tokenize("s.db.WithContext(ctx).\n\tAutoMigrate(&User{})\nlocalproxycfg.Sync(x)\nRegisterModel(m)\nengines[0].Sync(x)\n")
	var found [][]step
	var followed []bool
	for index, current := range tokens {
		if slices.Contains([]string{"AutoMigrate", "Sync", "RegisterModel"}, current.ident()) && followedBy(tokens, index, '(') {
			receiver, ok := receiverOf(tokens, index)
			found = append(found, receiver)
			if len(receiver) == 0 {
				found[len(found)-1] = nil
			}
			followed = append(followed, ok)
		}
	}
	want := [][]step{steps("s", false, "db", false, "WithContext", true), steps("localproxycfg", false), nil, nil}
	if !reflect.DeepEqual(found, want) || !reflect.DeepEqual(followed, []bool{true, true, true, false}) {
		t.Errorf("%v %v", found, followed)
	}
}

func TestDeclarationsByAssignment(t *testing.T) {
	tokens := tokenize("sess, err := a.NewSession()\ns.x = y\nz = w\nok := n == 1\nstore := &models.Store{DB: db}\nvar v = f()\nc := new(Cache)\nfor _, item := range items {}\np, q, r := u, &Store{}, t.Get()\nm, o := k + 1, w\n")
	expression := func(names ...any) []*assigned { return []*assigned{{steps: steps(names...)}} }
	expect := func(name string, wantNames []string, wantValues []*assigned) {
		t.Helper()
		names, values, ok := assignment(tokens, at(tokens, name), false)
		if !ok || !reflect.DeepEqual(names, wantNames) || (wantValues != nil && !reflect.DeepEqual(values, wantValues)) {
			t.Errorf("%s: %v %v %v", name, names, values, ok)
		}
	}
	expect("sess", []string{"sess", "err"}, expression("a", false, "NewSession", true))
	for _, name := range []string{"err", "x", "z"} {
		if _, _, ok := assignment(tokens, at(tokens, name), false); ok {
			t.Errorf("%s declares", name)
		}
	}
	expect("ok", []string{"ok"}, nil)
	expect("store", []string{"store"}, []*assigned{{steps: steps("models", false, "Store", false), literal: true}})
	expect("v", []string{"v"}, expression("f", true))
	expect("c", []string{"c"}, expression("new", true))
	expect("_", []string{"_", "item"}, nil)
	// Each of several expressions is its name's; one the reader can't follow to its end is none, and the next is read.
	expect("p", []string{"p", "q", "r"}, []*assigned{
		{steps: steps("u", false)}, {steps: steps("Store", false), literal: true}, {steps: steps("t", false, "Get", true)},
	})
	expect("m", []string{"m", "o"}, []*assigned{nil, {steps: steps("w", false)}})
}

func TestAVarGroupsSpecsDeclare(t *testing.T) {
	tokens := tokenize("var (\n\tdb, err = gorm.Open(d)\n)\nx = y\n")
	names, values, ok := assignment(tokens, at(tokens, "db"), true)
	if !ok || !reflect.DeepEqual(names, []string{"db", "err"}) ||
		!reflect.DeepEqual(values, []*assigned{{steps: steps("gorm", false, "Open", true)}}) {
		t.Errorf("%v %v %v", names, values, ok)
	}
	for _, name := range []string{"db", "x"} {
		if _, _, ok := assignment(tokens, at(tokens, name), false); ok {
			t.Errorf("%s declares", name)
		}
	}
}

func TestNamedAndUnnamedResults(t *testing.T) {
	imports := map[string]string{"gorm": "gorm.io/gorm"}
	first := func(source string) (goType, bool) {
		tokens := tokenize(source)
		return result(tokens, closing(tokens, at(tokens, "open")+1), imports)
	}
	gorm := goType{isORM: true, orm: Gorm}
	for source, want := range map[string]goType{
		"func open() *gorm.DB {}":                 gorm,
		"func open() (*gorm.DB, error) {}":        gorm,
		"func open() (db *gorm.DB, err error) {}": gorm,
		"func open() (a, b *gorm.DB) {}":          gorm,
		"func open() (int, *gorm.DB) {}":          {name: "int"},
	} {
		if found, ok := first(source); !ok || found != want {
			t.Errorf("%s: %+v", source, found)
		}
	}
	if found, ok := first("func open() {}"); ok {
		t.Errorf("%+v", found)
	}
}

func TestNamesAreDeclaredWithTypes(t *testing.T) {
	tokens := tokenize("func f(n int, a, b *xorm.Engine, w *Worker, s xorm.Statement, xs []int) {\n\treturn n\n}\n")
	imports := map[string]string{"xorm": "xorm.io/xorm"}
	expect := func(name string, imports map[string]string, wantNames []string, want goType, wantTyped bool) {
		t.Helper()
		names, declared, typed, ok := declaredType(tokens, at(tokens, name), imports)
		if !ok || !reflect.DeepEqual(names, wantNames) || typed != wantTyped || (typed && declared != want) {
			t.Errorf("%s: %v %+v %v %v", name, names, declared, typed, ok)
		}
	}
	expect("b", imports, []string{"b", "a"}, goType{isORM: true, orm: Xorm}, true)
	expect("n", imports, []string{"n"}, goType{name: "int"}, true)
	expect("w", imports, []string{"w"}, goType{name: "Worker"}, true)
	// Another type of the ORM's package, or a slice, declares a name the reader can't follow; a keyword, nothing.
	expect("s", imports, []string{"s"}, goType{}, false)
	expect("xs", imports, []string{"xs"}, goType{}, false)
	if _, _, _, ok := declaredType(tokens, at(tokens, "return"), imports); ok {
		t.Error("return declares")
	}
	other := map[string]string{"xorm": "example.com/not/xorm"}
	expect("b", other, []string{"b", "a"}, goType{path: "example.com/not/xorm", name: "Engine"}, true)
}
