// Package flowstest checks a composition of requestflows' stages the way the built-in's own conformance test does, so a
// team's extension test is a few lines: compose the convention, run it over a small synthetic module, and assert what
// it draws.
//
//	func TestTools(t *testing.T) {
//		c := flowstest.Compose(t, "testdata/service", requestflows.Options{}, compose)
//		if !c.Has("reads:tool:search->service:agent-store") {
//			t.Error(c.Added())
//		}
//	}
package flowstest

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor/pipeline"
	"github.com/githubnext/projections/packages/extractors/sdk-go/goprogram"
	"github.com/githubnext/projections/packages/extractors/sdk-go/requestflows"
)

// Composition is a composition's extraction of a module, beside the built-in's extraction of the same module.
type Composition struct {
	extractor.Extraction
	BuiltIn extractor.Extraction
	ids     map[string]bool
	added   []string
}

// Compose runs the built-in (requestflows.Default) and compose over the Go module in dir (patterns from options,
// default ./...) with the extension conformance harness (pipeline.Preserve), and fails t unless the composition:
//   - keeps every item the built-in draws, unchanged, so it builds on the built-in rather than changing what it finds:
//     each entity's label, evidence and data, and each relationship's ends and data. Only what new entry points
//     legitimately change may differ: a function's kind (the role an entry point runs it in, handler for one) and the
//     functions drawn inside it (data.folds), since a function an entry point now calls is drawn on its own;
//   - draws the same extraction when run again, so it is deterministic;
//   - draws a well-formed extraction: unique IDs, and relationships between items it draws (extractor.Normalize).
//
// It returns the composition's extraction for the test's own assertions. visitors, for an extension that gathers facts
// of its own (see requestflows.Run), each make a fresh visitor for every run, since a visitor keeps what it saw.
func Compose(t testing.TB, dir string, options requestflows.Options, compose func(requestflows.Options) requestflows.Pipeline,
	visitors ...func() goprogram.Visitor) *Composition {
	t.Helper()
	if options.Patterns == nil {
		options.Patterns = []string{"./..."}
	}
	run := func(composed requestflows.Pipeline) (extractor.Extraction, error) {
		var fresh []goprogram.Visitor
		for _, visitor := range visitors {
			fresh = append(fresh, visitor())
		}
		analysis, err := requestflows.Analyze(dir, options.Patterns, fresh...)
		if err != nil {
			return extractor.Extraction{}, fmt.Errorf("analyzing %s: %w", dir, err)
		}
		return requestflows.Build(analysis, dir, options, composed)
	}
	composition, err := pipeline.Preserve(
		func() (extractor.Extraction, error) { return run(requestflows.Default(options)) },
		func() (extractor.Extraction, error) { return run(compose(options)) },
		rolesAndFolds,
	)
	if err != nil {
		t.Errorf("%v: compose on top of requestflows.Default with items of your own, and keep every stage deterministic (sort what you range over a map)", err)
		return &Composition{ids: map[string]bool{}}
	}
	c := &Composition{BuiltIn: composition.BuiltIn, Extraction: composition.Extraction, ids: map[string]bool{}, added: composition.Added}
	for _, id := range ids(c.Extraction) {
		c.ids[id] = true
	}
	return c
}

// rolesAndFolds is the built-in's documented exception to exact preservation: a function's kind and the functions
// drawn inside it (data.folds) may differ, since new entry points legitimately change them.
func rolesAndFolds(before, after any) bool {
	was, ok := before.(extractor.Entity)
	is, isEntity := after.(extractor.Entity)
	if !ok || !isEntity || !strings.HasPrefix(was.ID, "func:") {
		return false
	}
	// Everything else of the entity, its identity, confidence and previous IDs among them, as it was.
	was.Kind, is.Kind = "", ""
	was.Data, is.Data = withoutFolds(was.Data), withoutFolds(is.Data)
	return jsonEqual(is, was)
}

// withoutFolds is data without the functions drawn inside the function (data.folds), which new entry points change.
func withoutFolds(data map[string]any) map[string]any {
	out := map[string]any{}
	for key, value := range data {
		if key != "folds" {
			out[key] = value
		}
	}
	return out
}

// jsonEqual reports whether a and b encode identically.
func jsonEqual(a, b any) bool {
	left, errLeft := json.Marshal(a)
	right, errRight := json.Marshal(b)
	return errLeft == nil && errRight == nil && string(left) == string(right)
}

// Has reports whether the composition draws an entity or relationship with id.
func (c *Composition) Has(id string) bool { return c.ids[id] }

// Added are the IDs of the items the composition draws that the built-in doesn't, sorted.
func (c *Composition) Added() []string { return c.added }

// Entity is the entity the composition draws with id.
func (c *Composition) Entity(id string) (extractor.Entity, bool) {
	i := slices.IndexFunc(c.Entities, func(e extractor.Entity) bool { return e.ID == id })
	if i < 0 {
		return extractor.Entity{}, false
	}
	return c.Entities[i], true
}

// Relationship is the relationship the composition draws with id.
func (c *Composition) Relationship(id string) (extractor.Relationship, bool) {
	i := slices.IndexFunc(c.Relationships, func(r extractor.Relationship) bool { return r.ID == id })
	if i < 0 {
		return extractor.Relationship{}, false
	}
	return c.Relationships[i], true
}

func ids(e extractor.Extraction) []string {
	var out []string
	for _, entity := range e.Entities {
		out = append(out, entity.ID)
	}
	for _, relationship := range e.Relationships {
		out = append(out, relationship.ID)
	}
	return out
}
