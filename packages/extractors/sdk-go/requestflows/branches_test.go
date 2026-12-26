package requestflows_test

import (
	"fmt"
	"go/token"
	"go/types"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/requestflows"
)

var paths = filepath.Join("testdata", "paths")

func analyzePaths(t *testing.T) *requestflows.Analysis {
	t.Helper()
	analysis, err := requestflows.Analyze(paths, []string{"./..."})
	if err != nil {
		t.Fatal(err)
	}
	return analysis
}

func function(t *testing.T, analysis *requestflows.Analysis, name string) *types.Func {
	t.Helper()
	fn, err := analysis.Function(name)
	if err != nil {
		t.Fatal(err)
	}
	return fn
}

// describe writes a condition structurally: the variable, the index or length, the operator and the constants.
func describe(condition requestflows.Condition) string {
	if condition.Opaque {
		var calls []string
		for _, call := range condition.Calls {
			calls = append(calls, call.Name())
		}
		return "opaque(" + condition.Text + " calls " + strings.Join(calls, ",") + ")"
	}
	var any []string
	for _, comparison := range condition.Any {
		subject := comparison.Subject.Root.Name()
		if comparison.Subject.Indexed {
			subject = fmt.Sprintf("%s[%d]", subject, comparison.Subject.Index)
		}
		if comparison.Length {
			subject = "len(" + subject + ")"
		}
		any = append(any, subject+" "+comparison.Op.String()+" "+comparison.Value.Text)
	}
	return strings.Join(any, " || ")
}

func describeBranch(branch requestflows.Branch) string {
	var conditions, calls []string
	for _, condition := range branch.Conditions {
		conditions = append(conditions, describe(condition))
	}
	if branch.Default {
		conditions = append(conditions, "default")
	}
	for _, call := range branch.Calls {
		calls = append(calls, call.Name())
	}
	return strings.Join(conditions, " && ") + " -> " + strings.Join(calls, ",")
}

// Each case and if is a branch with its conditions read structurally: index and length comparisons either way round,
// || alternatives, a case's constants, and a predicate call as an opaque term.
func TestBranchesReadTheirConditions(t *testing.T) {
	analysis := analyzePaths(t)
	facts := analysis.Facts()
	var got []string
	for _, name := range []string{"api.(*Handler).ServeHTTP", "api.(*Handler).orders"} {
		for _, at := range facts.BranchesIn(function(t, analysis, name)) {
			got = append(got, describeBranch(facts.Branches[at]))
		}
	}
	want := []string{
		"len(path) == 2 && path[0] == stores -> store",
		"len(path) >= 4 && path[0] == stores || path[0] == malls && path[2] == orders -> orders",
		"opaque(ready(r) calls ready) -> health",
		"len(path) == 2 && path[1] == refund -> refund",
		"len(path) > 3 -> missing",
		"path[1] == list || path[1] == all -> list",
		"default -> missing",
	}
	if !slices.Equal(got, want) {
		t.Errorf("branches:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// A call records its arguments that are a variable or a slice of one from a constant index, against the callee's
// parameters, with the branch the call is in, so a convention carries a matched prefix into the dispatcher it hands
// the rest to.
func TestCallsNameTheParameterASliceBecomes(t *testing.T) {
	analysis := analyzePaths(t)
	facts := analysis.Facts()
	orders := function(t, analysis, "api.(*Handler).orders")
	var found []requestflows.Call
	for _, call := range facts.CallsIn(function(t, analysis, "api.(*Handler).ServeHTTP")) {
		if call.Callee == orders {
			found = append(found, call)
		}
	}
	// w, r and path[2:]; path[1] is neither a variable nor a slice of one.
	if len(found) != 1 || len(found[0].Arguments) != 3 {
		t.Fatalf("calls of orders: %+v", found)
	}
	argument := found[0].Arguments[2]
	if argument.Param.Name() != "path" || argument.Value.Root.Name() != "path" || !argument.Slice || argument.Low != 2 {
		t.Errorf("argument: param %s, value %s, slice %v from %d", argument.Param.Name(), argument.Value.Text, argument.Slice, argument.Low)
	}
	chain := facts.Chain(found[0].Branch)
	if len(chain) != 1 || describeBranch(chain[0]) != "len(path) >= 4 && path[0] == stores || path[0] == malls && path[2] == orders -> orders" {
		t.Errorf("chain: %v", chain)
	}
}

// A switch's cases name each other, so a convention knows what its default case runs unless.
func TestCasesNameTheirSiblings(t *testing.T) {
	analysis := analyzePaths(t)
	facts := analysis.Facts()
	at := facts.BranchesIn(function(t, analysis, "api.(*Handler).orders"))
	list, missing := facts.Branches[at[2]], facts.Branches[at[3]]
	if !missing.Default || !slices.Equal(missing.Siblings, []int{at[2]}) || !slices.Equal(list.Siblings, []int{at[3]}) {
		t.Errorf("siblings: list %v, default %v", list.Siblings, missing.Siblings)
	}
}

// Each struct literal of a table is a record of its fields' constants, looked up by field.
func TestTableRowsAreRecords(t *testing.T) {
	analysis := analyzePaths(t)
	method, err := analysis.Field("api.Route", "Method")
	if err != nil {
		t.Fatal(err)
	}
	target, err := analysis.Field("api.Route", "Target")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, record := range analysis.Facts().Records {
		if record.Table == nil || record.Table.Name() != "Routes" {
			continue
		}
		m, _ := record.Value(method)
		to, _ := record.Value(target)
		got = append(got, m.Text+" "+to.Text)
	}
	want := []string{"GET /shop/stores/{}", "POST /shop/stores/{}/orders/refund"}
	if !slices.Equal(got, want) {
		t.Errorf("records %v, want %v", got, want)
	}
}

// A call after an if statement that returns names the branch it runs unless: the write runs only when the request
// isn't a GET.
func TestCallsAfterAReturningBranchNameIt(t *testing.T) {
	analysis := analyzePaths(t)
	facts := analysis.Facts()
	store := function(t, analysis, "api.(*Handler).store")
	guard := facts.BranchesIn(store)[0]
	unless := map[string][]int{}
	for _, call := range facts.CallsIn(store) {
		unless[call.Callee.Name()] = call.Unless
	}
	if len(unless["read"]) != 0 || !slices.Equal(unless["write"], []int{guard}) {
		t.Errorf("unless: %v, guard %d", unless, guard)
	}
	method := facts.Branches[guard].Conditions[0].Any[0]
	if field := method.Subject.Field(); field == nil || field.Name() != "Method" || method.Value.Text != "GET" {
		t.Errorf("guard: %+v", method)
	}
}

// A comparison with the constant on the left is read with the subject first: `3 < len(path)` is `len(path) > 3`.
func TestComparisonsPutTheSubjectFirst(t *testing.T) {
	analysis := analyzePaths(t)
	facts := analysis.Facts()
	at := facts.BranchesIn(function(t, analysis, "api.(*Handler).orders"))
	for i, want := range []token.Token{token.EQL, token.GTR} {
		got := facts.Branches[at[i]].Conditions[0].Any[0]
		if !got.Length || got.Op != want {
			t.Errorf("branch %d: %+v, want len(path) %s", i, got, want)
		}
	}
}

// A path dispatcher's routes: each branch that matches segments and hands none on, with the prefix its callers
// matched, and what it runs.
func TestPathRoutesFollowTheSegmentsHandedOn(t *testing.T) {
	analysis := analyzePaths(t)
	routes, err := analysis.PathRoutes(requestflows.PathDispatch{Func: "api.(*Handler).ServeHTTP", Variable: "path", Prefix: "/shop/"})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, route := range routes {
		var runs []string
		for _, fn := range route.Runs(nil) {
			runs = append(runs, fn.Name())
		}
		got = append(got, route.Pattern+" -> "+strings.Join(runs, ","))
	}
	want := []string{
		"/shop/malls/{}/orders/all/… -> list",
		"/shop/malls/{}/orders/list/… -> list",
		"/shop/malls/{}/orders/refund -> refund",
		"/shop/malls/{}/orders/{}/{}/{}/… -> missing",
		"/shop/stores/{} -> store",
		"/shop/stores/{}/orders/all/… -> list",
		"/shop/stores/{}/orders/list/… -> list",
		"/shop/stores/{}/orders/refund -> refund",
		"/shop/stores/{}/orders/{}/{}/{}/… -> missing",
	}
	if !slices.Equal(got, want) {
		t.Errorf("routes:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if _, err := analysis.PathRoutes(requestflows.PathDispatch{Func: "api.(*Handler).ServeHTTP", Variable: "parts", Prefix: "/shop/"}); err == nil {
		t.Error("a variable the dispatcher doesn't test: no error")
	}
}

// A GET skips what its handler does only after the GET branch returns, and a PUT what it does only in that branch.
func TestMethodScopesSkipOtherMethodsCalls(t *testing.T) {
	analysis := analyzePaths(t)
	facts := analysis.Facts()
	store := function(t, analysis, "api.(*Handler).store")
	read, write := function(t, analysis, "api.(*Handler).read"), function(t, analysis, "api.(*Handler).write")
	get, put := facts.ForMethod("GET"), facts.ForMethod("PUT")
	if get.Skips(store, read) || !get.Skips(store, write) || !put.Skips(store, read) || put.Skips(store, write) {
		t.Errorf("GET skips read %v, write %v; PUT skips read %v, write %v",
			get.Skips(store, read), get.Skips(store, write), put.Skips(store, read), put.Skips(store, write))
	}
}

// A default case runs for a method a sibling tests together with something else, and a case another falls into runs
// for that one's method too; calls in a case's own expression are recorded.
func TestMethodScopesKeepDefaultsAndFallthroughs(t *testing.T) {
	analysis := analyzePaths(t)
	facts := analysis.Facts()
	listing := function(t, analysis, "api.(*Handler).listing")
	one, all := function(t, analysis, "api.(*Handler).one"), function(t, analysis, "api.(*Handler).all")
	headers, allowed := function(t, analysis, "api.(*Handler).headers"), function(t, analysis, "api.(*Handler).allowed")
	get, put := facts.ForMethod("GET"), facts.ForMethod("PUT")
	if get.Skips(listing, all) || get.Skips(listing, headers) || get.Skips(listing, one) {
		t.Errorf("GET skips all %v, headers %v, one %v", get.Skips(listing, all), get.Skips(listing, headers), get.Skips(listing, one))
	}
	if put.Skips(listing, all) || !put.Skips(listing, headers) || !put.Skips(listing, one) {
		t.Errorf("PUT skips all %v, headers %v, one %v", put.Skips(listing, all), put.Skips(listing, headers), put.Skips(listing, one))
	}
	if !slices.ContainsFunc(facts.CallsIn(listing), func(call requestflows.Call) bool { return call.Callee == allowed }) {
		t.Error("the call in a case expression isn't recorded")
	}
}

// A dispatcher handed the rest of the path by callers that matched different heads serves its routes under each.
func TestPathRoutesKeepEachCallersHead(t *testing.T) {
	analysis := analyzePaths(t)
	routes, err := analysis.PathRoutes(requestflows.PathDispatch{Func: "api.(*Handler).branches", Variable: "path", Prefix: "/x/"})
	if err != nil {
		t.Fatal(err)
	}
	var patterns []string
	for _, route := range routes {
		patterns = append(patterns, route.Pattern)
	}
	// shelves' count route under each head, and its fallback for the rest of what it is handed.
	if !slices.Equal(patterns, []string{"/x/malls", "/x/malls/{}/count", "/x/stores", "/x/stores/{}/count"}) {
		t.Errorf("routes: %v", patterns)
	}
}

// A table of pointers whose literals are elided is a table of records of the pointed-to type; a route built by hand,
// and boundary reach without a classify, don't panic.
func TestRecordsOfPointersAndZeroValues(t *testing.T) {
	analysis := analyzePaths(t)
	var found []string
	for _, record := range analysis.Facts().Records {
		if record.Table != nil && record.Table.Name() == "Malls" {
			found = append(found, types.TypeString(record.Type, nil))
		}
	}
	if !slices.Equal(found, []string{"example.com/paths/api.Mall"}) {
		t.Errorf("records of Malls: %v", found)
	}
	if runs := (requestflows.PathRoute{}).Runs(nil); runs != nil {
		t.Errorf("a zero route runs %v", runs)
	}
	options := requestflows.Options{}
	if _, err := requestflows.Build(analysis, paths, options, requestflows.Default(options).After(requestflows.StageReach, requestflows.BoundaryReachFor(nil))); err != nil {
		t.Error(err)
	}
}
