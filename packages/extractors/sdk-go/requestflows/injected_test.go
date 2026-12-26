package requestflows_test

import (
	"go/types"
	"path/filepath"
	"slices"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/requestflows"
)

// A function injected into a field and handed to another component, as an argument or in a struct literal, is reached
// through whoever hands it on, even when the component is a boundary reach doesn't follow: each route reaches the audit
// log the configuration injects.
func TestAFunctionHandedOnIsReached(t *testing.T) {
	dir := filepath.Join("testdata", "injected")
	analysis, err := requestflows.Analyze(dir, []string{"./..."})
	if err != nil {
		t.Fatal(err)
	}
	queue := func(_, callee *types.Func) (requestflows.Verdict, requestflows.Boundary) {
		if callee.Pkg().Path() == "example.com/injected/jobs" {
			return requestflows.Cross, requestflows.Boundary{System: "Job queue", Write: true, Category: "queue", Icon: "inbox"}
		}
		return requestflows.Follow, requestflows.Boundary{}
	}
	options := requestflows.Options{}
	stages := requestflows.Default(options).After(requestflows.StageReach, requestflows.BoundaryReach(queue))
	extraction, err := requestflows.Build(analysis, dir, options, stages)
	if err != nil {
		t.Fatal(err)
	}
	var metadata map[string]any
	for _, entity := range extraction.Entities {
		if entity.ID == "boundary:job-queue:write" {
			metadata = entity.Data
		}
	}
	if metadata["category"] != "queue" || metadata["icon"] != "inbox" {
		t.Errorf("missing classifier metadata on job queue: %v", metadata)
	}
	reaches := map[string][]string{}
	for _, relationship := range extraction.Relationships {
		if relationship.Kind == "reaches" {
			reaches[relationship.From] = append(reaches[relationship.From], relationship.To)
		}
	}
	// /jobs hands the hook on as an argument (`OnDone(s.audit)`), /report in a struct literal (`jobs.Options{OnDone:
	// s.audit}`).
	want := []string{"boundary:job-queue:write", "boundary:sql-database:write"}
	for _, route := range []string{"route:ANY /jobs", "route:ANY /report"} {
		got := reaches[route]
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s reaches %v, want %v (all: %v)", route, got, want, reaches)
		}
	}
}
