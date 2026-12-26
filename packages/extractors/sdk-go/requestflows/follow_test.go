package requestflows_test

import (
	"path/filepath"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/requestflows"
)

// A handler built by a function with several results, kept in a struct field and called through it, is followed to
// what it serves: the route reaches the API behind the gate handler, and the API's write.
func TestAHandlerKeptInAFieldAcrossCallsIsFollowed(t *testing.T) {
	dir := filepath.Join("testdata", "wrapped")
	analysis, err := requestflows.Analyze(dir, []string{"./..."})
	if err != nil {
		t.Fatal(err)
	}
	extraction, err := requestflows.Build(analysis, dir, requestflows.Options{}, requestflows.Default(requestflows.Options{}))
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	for _, relationship := range extraction.Relationships {
		ids[relationship.ID] = true
	}
	for _, id := range []string{
		"calls:func:(*example.com/wrapped/gate.Handler).ServeHTTP->func:(*example.com/wrapped/api.Handler).ServeHTTP",
		"writes:func:(*example.com/wrapped/api.Handler).ServeHTTP->sink:database:sql-database",
	} {
		if !ids[id] {
			t.Errorf("missing %s in %v", id, ids)
		}
	}
}
