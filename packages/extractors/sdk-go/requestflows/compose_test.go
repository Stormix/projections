package requestflows_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"go/types"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/requestflows"
	"github.com/githubnext/projections/packages/extractors/sdk-go/requestflows/flowstest"
)

// run runs stages over the tools fixture.
func run(t *testing.T, stages requestflows.Pipeline) error {
	t.Helper()
	dir := filepath.Join("testdata", "tools")
	analysis, err := requestflows.Analyze(dir, []string{"./..."})
	if err != nil {
		t.Fatal(err)
	}
	_, err = requestflows.Build(analysis, dir, requestflows.Options{}, stages)
	return err
}

func TestACompositionFailsSayingWhatToFix(t *testing.T) {
	defaults := requestflows.Default(requestflows.Options{})
	for _, c := range []struct {
		name   string
		stages requestflows.Pipeline
		says   string
	}{
		{"a missing stage", defaults.Before("rech", requestflows.Stage{Name: "x", Run: func(*requestflows.Context) error { return nil }}),
			"was to run a stage before `rech`, which it doesn't have; its stages are go-request-flows/flag-checks, go-request-flows/flags, go-request-flows/routes, go-request-flows/reach"},
		{"a missing stage after one that fails", defaults.Before(requestflows.StageFlagChecks, requestflows.Stage{Name: "fails", Run: func(*requestflows.Context) error {
			return errors.New("an earlier stage failed")
		}}).After("nope"), "was to run a stage after `nope`, which it doesn't have"},
		{"a panic", defaults.After(requestflows.StageRoutes, requestflows.Stage{Name: "broken", Run: func(*requestflows.Context) error {
			var entries []*requestflows.Entry
			_ = entries[1]
			return nil
		}}), `stage "broken" failed: runtime error: index out of range`},
		{"a reserved namespace", defaults.Before(requestflows.StageReach, requestflows.Dispatch("route", requestflows.ByField("tools.Call", "Name"))),
			`namespace "route" is the built-in's own`},
		{"an unknown field", defaults.Before(requestflows.StageReach, requestflows.Dispatch("tool", requestflows.ByField("tools.Call", "Tool"))),
			`tools.Call has no field Tool`},
		{"an unknown type", defaults.Before(requestflows.StageReach, requestflows.Dispatch("tool", requestflows.ByField("tools.Request", "Name"))),
			`the module declares no type tools.Request: name it relative to the module example.com/tools`},
		{"an unknown function", defaults.Before(requestflows.StageReach, requestflows.Stage{Name: "lookup", Run: func(cx *requestflows.Context) error {
			_, err := cx.Function("tools.readOnly")
			return err
		}}), `the module declares no function tools.readOnly`},
		{"an entry point added after reach", defaults.After(requestflows.StageReach, requestflows.Background("background")),
			`was added after the reach stage, which draws them: put the stage that adds it before requestflows.StageReach`},
		{"a reserved entity", defaults.After(requestflows.StageRoutes, requestflows.Stage{Name: "replace", Run: func(cx *requestflows.Context) error {
			return requestflows.Draw(cx.Graph, requestflows.Node[requestflows.NoData]{ID: "sink:database:sql-database", Kind: "database"})
		}}), `namespace "sink" is the built-in's own`},
		{"an entity without a namespace", defaults.After(requestflows.StageRoutes, requestflows.Stage{Name: "bare", Run: func(cx *requestflows.Context) error {
			return requestflows.Draw(cx.Graph, requestflows.Node[requestflows.NoData]{ID: "store", Kind: "service"})
		}}), `entity "store" has no namespace`},
		{"a boundary without a system", defaults.Before(requestflows.StageReach, requestflows.Stage{Name: "dispatcher", Run: func(cx *requestflows.Context) error {
			run, err := cx.Function("server.(*Server).Run")
			if err != nil {
				return err
			}
			entry, err := cx.AddEntry("dispatcher", "run", "Run", nil)
			if err == nil {
				entry.Runs(run)
			}
			return err
		}}).
			After(requestflows.StageReach, requestflows.BoundaryReach(func(_, _ *types.Func) (requestflows.Verdict, requestflows.Boundary) {
				return requestflows.Cross, requestflows.Boundary{}
			})), `crosses a boundary but named no system`},
	} {
		err := run(t, c.stages)
		if err == nil || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%s: got %v, want it to say %q", c.name, err, c.says)
		}
	}
}

func TestTheFirstMissingStageIsReportedAndCannotBeLeftOut(t *testing.T) {
	mine := requestflows.Stage{Name: "mine", Run: func(*requestflows.Context) error { return nil }}
	stages := requestflows.Default(requestflows.Options{}).Replace("nope", mine).Without("missing nope").Before("also-nope")
	says := "was to run a stage in place of `nope`, which it doesn't have; its stages are go-request-flows/flag-checks, go-request-flows/flags,"
	if err := stages.Check(); err == nil || !strings.Contains(err.Error(), says) {
		t.Errorf("Check: got %v, want it to say %q", err, says)
	}
	if err := run(t, stages); err == nil || !strings.Contains(err.Error(), says) || strings.Contains(err.Error(), "missing nope") {
		t.Errorf("Run: got %v, want it to say %q", err, says)
	}
}

func TestACompositionThatChangesItsOptionsDoesntChangeWhatLoads(t *testing.T) {
	root, err := filepath.Abs(filepath.Join("testdata", "tools"))
	if err != nil {
		t.Fatal(err)
	}
	text, err := json.Marshal(map[string]any{"protocolVersion": 0,
		"projection":   map[string]any{"id": "flows", "definition": map[string]any{"id": "flows", "inputs": map[string]any{"flagChecks": []string{"enabled"}}}},
		"repository":   map[string]any{"mode": "materialized", "root": root, "revision": map[string]any{"kind": "working-tree"}},
		"capabilities": map[string]any{"trusted": true}})
	if err != nil {
		t.Fatal(err)
	}
	request, err := extractor.ReadRequest(strings.NewReader(string(text)))
	if err != nil {
		t.Fatal(err)
	}
	var seen []string
	compose := func(options requestflows.Options) requestflows.Pipeline {
		options.Patterns[0] = "./missing/..."
		options.FlagChecks[0] = "mine"
		stages := requestflows.Default(options)
		return stages.After(stages[len(stages)-1].Name, requestflows.Stage{Name: "mine", Run: func(cx *requestflows.Context) error {
			seen = cx.Options.FlagChecks
			return nil
		}})
	}
	extraction, err := requestflows.Extract(request, compose)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(seen, " ") != "mine" {
		t.Errorf("the stages saw %v, not the options the composition was given", seen)
	}
	if extraction.Presence != extractor.Present || len(extraction.Entities) == 0 {
		t.Errorf("%s: %d entities", extraction.Presence, len(extraction.Entities))
	}
}

func TestAPatternsMissingDirectoryIsNamedAsItsAnchor(t *testing.T) {
	root, err := filepath.Abs(filepath.Join("testdata", "tools"))
	if err != nil {
		t.Fatal(err)
	}
	text, err := json.Marshal(map[string]any{"protocolVersion": 0,
		"projection":   map[string]any{"id": "flows", "definition": map[string]any{"id": "flows", "inputs": map[string]any{"patterns": []string{"./...", "./missing/..."}}}},
		"repository":   map[string]any{"mode": "materialized", "root": root, "revision": map[string]any{"kind": "working-tree"}},
		"capabilities": map[string]any{"trusted": true}})
	if err != nil {
		t.Fatal(err)
	}
	request, err := extractor.ReadRequest(strings.NewReader(string(text)))
	if err != nil {
		t.Fatal(err)
	}
	extraction, err := requestflows.Extract(request, requestflows.Default)
	if err != nil {
		t.Fatal(err)
	}
	// As SubjectExists names it when no pattern's directory is there, so a comparison matches the two.
	if extraction.Presence != extractor.Present || strings.Join(extraction.MissingInputs, " ") != "missing" {
		t.Errorf("%s: missing inputs %q, want [missing]", extraction.Presence, extraction.MissingInputs)
	}
}

func TestExtractChecksTheCompositionBeforeTheModuleLoads(t *testing.T) {
	root := t.TempDir()
	for name, text := range map[string]string{"go.mod": "module example.com/broken\n\ngo 1.21\n", "broken.go": "package broken\n\nfunc {\n"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	text, err := json.Marshal(map[string]any{"protocolVersion": 0,
		"projection":   map[string]any{"id": "flows", "definition": map[string]any{"id": "flows", "inputs": map[string]any{}}},
		"repository":   map[string]any{"mode": "materialized", "root": root, "revision": map[string]any{"kind": "working-tree"}},
		"capabilities": map[string]any{"trusted": true}})
	if err != nil {
		t.Fatal(err)
	}
	request, err := extractor.ReadRequest(strings.NewReader(string(text)))
	if err != nil {
		t.Fatal(err)
	}
	compose := func(options requestflows.Options) requestflows.Pipeline {
		return requestflows.Default(options).After("nope")
	}
	_, err = requestflows.Extract(request, compose)
	if err == nil || !strings.Contains(err.Error(), "a stage after `nope`, which it doesn't have") {
		t.Errorf("got %v", err)
	}
}

func TestAnAnalysisServesOneRun(t *testing.T) {
	dir := filepath.Join("testdata", "tools")
	analysis, err := requestflows.Analyze(dir, []string{"./..."})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := requestflows.Build(analysis, dir, requestflows.Options{}, requestflows.Default(requestflows.Options{})); err != nil {
		t.Fatal(err)
	}
	_, err = requestflows.Build(analysis, dir, requestflows.Options{}, requestflows.Default(requestflows.Options{}))
	if err == nil || !strings.Contains(err.Error(), "call Analyze again") {
		t.Errorf("a second Build: %v", err)
	}
}

func TestTypedDataEncodesAsAnObjectAndNilAsNone(t *testing.T) {
	type data struct {
		Name string `json:"name"`
	}
	graph := requestflows.NewGraph()
	var none *data
	for _, err := range []error{
		requestflows.Draw(graph, requestflows.Node[data]{ID: "tool:a", Kind: "tool", Data: data{"a"}}),
		requestflows.Draw(graph, requestflows.Node[*data]{ID: "tool:b", Kind: "tool", Data: none}),
	} {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := graph.Lookup("tool:a").Data["name"]; got != "a" {
		t.Errorf("tool:a has %v", got)
	}
	if got := graph.Lookup("tool:b").Data; got != nil {
		t.Errorf("tool:b has %v", got)
	}
	err := requestflows.Draw(graph, requestflows.Node[[]string]{ID: "tool:c", Kind: "tool", Data: []string{"x"}})
	if err == nil || !strings.Contains(err.Error(), "must encode to a JSON object") {
		t.Errorf("a list as data: %v", err)
	}
}

func TestAnEntryPointIsAddedOncePerID(t *testing.T) {
	err := run(t, requestflows.Pipeline{{Name: "entries", Run: func(cx *requestflows.Context) error {
		first, err := cx.AddEntry("tool", "search", "search", nil)
		if err != nil {
			return err
		}
		again, err := cx.AddEntry("tool", "search", "Search", nil)
		if err != nil {
			return err
		}
		if first != again || len(cx.Entries()) != 1 || first.ID != "tool:search" || first.Kind != "tool" {
			t.Errorf("added %v and %v: %v", first, again, cx.Entries())
		}
		if _, err := cx.AddEntry("Tools", "x", "x", nil); err == nil {
			t.Error("a namespace with capitals was accepted")
		}
		return nil
	}}})
	if err != nil {
		t.Fatal(err)
	}
}

// Boundary reach alone, without the reach stage that draws the functions, is a small extraction of entry points and
// the kinds of boundary each reaches, every relationship between items it draws.
func TestBoundaryReachAloneIsWellFormed(t *testing.T) {
	dir := filepath.Join("testdata", "tools")
	analysis, err := requestflows.Analyze(dir, []string{"./..."})
	if err != nil {
		t.Fatal(err)
	}
	stages := requestflows.Pipeline{
		requestflows.Routes(),
		requestflows.Dispatch("tool", requestflows.ByField("tools.Call", "Name")),
		requestflows.BoundaryReach(nil),
	}
	extraction, err := requestflows.Build(analysis, dir, requestflows.Options{}, stages)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := extractor.Normalize(extraction); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, entity := range extraction.Entities {
		ids = append(ids, entity.ID)
	}
	want := []string{"boundary:sql-database:call", "boundary:sql-database:write", "route:GET /health", "tool:publish", "tool:search"}
	if strings.Join(ids, ",") != strings.Join(want, ",") {
		t.Errorf("entities %v", ids)
	}
}

// BoundaryReach's output is API that views read: boundary entities and reaches relationships, with these IDs, kinds
// and data. Changing any of it breaks them.
func TestBoundaryReachKeepsItsShape(t *testing.T) {
	dir := filepath.Join("testdata", "tools")
	analysis, err := requestflows.Analyze(dir, []string{"./..."})
	if err != nil {
		t.Fatal(err)
	}
	stages := requestflows.Pipeline{requestflows.Dispatch("tool", requestflows.ByField("tools.Call", "Name")), requestflows.BoundaryReach(nil)}
	extraction, err := requestflows.Build(analysis, dir, requestflows.Options{}, stages)
	if err != nil {
		t.Fatal(err)
	}
	boundary := func(id string) extractor.Entity {
		for _, entity := range extraction.Entities {
			if entity.ID == id {
				return entity
			}
		}
		t.Fatalf("no %s", id)
		return extractor.Entity{}
	}
	write := boundary("boundary:sql-database:write")
	if write.Kind != "boundary" || write.Label != "SQL database write" || write.Data["system"] != "SQL database" || write.Data["write"] != true {
		t.Errorf("write boundary %+v", write)
	}
	call := boundary("boundary:sql-database:call")
	if call.Data["write"] != false || call.Label != "SQL database call" {
		t.Errorf("call boundary %+v", call)
	}
	for _, b := range []extractor.Entity{write, call} {
		if _, hasIcon := b.Data["icon"]; b.Data["category"] != "database" || hasIcon {
			t.Errorf("expected database category and no icon on %+v", b)
		}
	}
	found := false
	for _, relationship := range extraction.Relationships {
		if relationship.ID != "reaches:tool:publish->boundary:sql-database:write" {
			continue
		}
		found = true
		_, hasVia := relationship.Data["via"].(string)
		_, hasPath := relationship.Data["path"].([]any)
		if relationship.Kind != "reaches" || relationship.From != "tool:publish" || !hasVia || !hasPath {
			t.Errorf("reaches %+v", relationship)
		}
	}
	if !found {
		t.Error("tool:publish reaches no SQL database write")
	}
	volatile := map[string]bool{}
	for _, v := range extraction.Volatile {
		if v.Collection == "relationships" && len(v.Kinds) == 1 && v.Kinds[0] == "reaches" {
			volatile[v.Path] = true
		}
	}
	if !volatile["/data/via"] || !volatile["/data/path"] {
		t.Errorf("volatile %+v", extraction.Volatile)
	}
}

// Review regressions, over a module with the harder cases (testdata/edge): what a convention's entry points run, and
// how the kit and inputs hold a composition to account.
func TestEntryPointsRunWhatTheirCodeRuns(t *testing.T) {
	compose := func(options requestflows.Options) requestflows.Pipeline {
		return requestflows.Default(options).
			Before(requestflows.StageReach,
				requestflows.Dispatch("tool", requestflows.ByField("tools.Call", "Name")),
				requestflows.Background("background"),
				requestflows.Stage{Name: "evidence", Run: func(cx *requestflows.Context) error {
					entry, err := cx.AddEntry("job", "nightly", "nightly", nil)
					entry.File, entry.Line = "server/server.go", 1
					return err
				}},
			).
			After(requestflows.StageReach, requestflows.BoundaryReach(nil))
	}
	c := flowstest.Compose(t, filepath.Join("testdata", "edge"), requestflows.Options{}, compose)
	for _, id := range []string{
		// An interface method a case calls runs each module type's implementation.
		"calls:tool:archive-all->func:(example.com/edge/server.dbArchiver).Archive",
		"reaches:tool:archive-all->boundary:sql-database:write",
		// A generic function's instantiation runs its declaration.
		"calls:tool:batch->func:example.com/edge/server.batch",
		"reaches:tool:batch->boundary:sql-database:write",
		// A function that reads and writes reaches both.
		"reaches:tool:sync->boundary:sql-database:call",
		"reaches:tool:sync->boundary:sql-database:write",
		// A goroutine literal that does more runs as itself, its own client calls included.
		"writes:background:go server.(*Server).Start->sink:database:sql-database",
		"reaches:background:go server.(*Server).Start->boundary:sql-database:write",
	} {
		if !c.Has(id) {
			t.Errorf("missing %s in %v", id, c.Added())
		}
	}
	if job, _ := c.Entity("job:nightly"); len(job.Evidence) != 1 || job.Evidence[0].Source != "server/server.go" {
		t.Errorf("job:nightly has evidence %v", job.Evidence)
	}
}

// recorder is a testing.TB that keeps the errors it is given.
type recorder struct {
	testing.TB
	errors []string
}

func (r *recorder) Helper()           {}
func (r *recorder) Error(args ...any) { r.errors = append(r.errors, fmt.Sprint(args...)) }
func (r *recorder) Errorf(format string, args ...any) {
	r.errors = append(r.errors, fmt.Sprintf(format, args...))
}

func TestTheKitRefusesACompositionThatChangesTheBuiltInsItems(t *testing.T) {
	relabel := func(options requestflows.Options) requestflows.Pipeline {
		return requestflows.Default(options).After(requestflows.StageReach, requestflows.Stage{Name: "relabel", Run: func(cx *requestflows.Context) error {
			cx.Graph.Lookup("route:GET /health").Label = "health"
			return nil
		}})
	}
	r := &recorder{TB: t}
	flowstest.Compose(r, filepath.Join("testdata", "edge"), requestflows.Options{}, relabel)
	if len(r.errors) == 0 || !strings.Contains(strings.Join(r.errors, "\n"), "changed built-in item route:GET /health") {
		t.Errorf("the kit said %v", r.errors)
	}
}

func TestEmptyPatternsAreAConfigurationError(t *testing.T) {
	request, err := extractor.ReadRequest(strings.NewReader(`{"protocolVersion":0,"projection":{"id":"flows","definition":` +
		`{"id":"flows","inputs":{"patterns":[]}}},"repository":{"mode":"in-place","root":"/repo",` +
		`"revision":{"kind":"working-tree","ref":"WORKTREE","commit":"","dirty":true}},"capabilities":{"trusted":true,"network":false}}`))
	if err != nil {
		t.Fatal(err)
	}
	_, err = requestflows.ReadOptions(request)
	// The summary is the built-in's own words, shared beyond the run's log; what was wrong is its first error.
	var failed *extractor.Failed
	if !errors.As(err, &failed) ||
		failed.Summary != "inputs.patterns isn't a list of Go package patterns: set it to patterns relative to the module, such as ./..., not command flags" ||
		failed.First == nil || !strings.Contains(failed.First.Message, "inputs.patterns must contain Go package patterns") {
		t.Errorf("empty patterns: %v", err)
	}
}
