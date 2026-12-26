package requestflows_test

import (
	"fmt"
	"go/types"
	"path/filepath"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/requestflows"
)

// The module the examples read: a server with a health route, tools dispatched by the Name field of a tools.Call, and
// a loop it starts in the background.
var service = filepath.Join("testdata", "tools")

// printItems prints the IDs of the items the stages draw over the example module that contain one of words.
func printItems(stages requestflows.Pipeline, words ...string) {
	printItemsIn(service, stages, words...)
}

// printItemsIn prints the items of the module in dir that stages draw whose IDs contain one of words.
func printItemsIn(dir string, stages requestflows.Pipeline, words ...string) {
	analysis, err := requestflows.Analyze(dir, []string{"./..."})
	if err != nil {
		fmt.Println(err)
		return
	}
	extraction, err := requestflows.Build(analysis, dir, requestflows.Options{}, stages)
	if err != nil {
		fmt.Println(err)
		return
	}
	for _, entity := range extraction.Entities {
		for _, word := range words {
			if strings.Contains(entity.ID, word) {
				fmt.Println(entity.ID)
				break
			}
		}
	}
	for _, relationship := range extraction.Relationships {
		for _, word := range words {
			if strings.Contains(relationship.ID, word) {
				fmt.Println(relationship.ID)
				break
			}
		}
	}
}

// The built-in is Default; an extension puts stages of its own into it by name.
func ExamplePipeline_Before() {
	stages := requestflows.Default(requestflows.Options{}).Before(requestflows.StageReach,
		requestflows.Dispatch("tool", requestflows.ByField("tools.Call", "Name")))
	printItems(stages, "tool:")
	// Output:
	// tool:publish
	// tool:search
	// calls:tool:publish->func:(*example.com/tools/server.Server).publish
	// calls:tool:search->func:(*example.com/tools/server.Server).search
}

// A goroutine the module starts is an entry point too.
func ExampleBackground() {
	stages := requestflows.Default(requestflows.Options{}).Before(requestflows.StageReach, requestflows.Background("background"))
	printItems(stages, "background:")
	// Output:
	// background:go server.(*Server).sweep
	// calls:background:go server.(*Server).sweep->func:(*example.com/tools/server.Server).sweep
}

// A convention's own systems: whatever a call into the tools package reaches is the tool registry, read; the core's
// sinks are boundaries too.
func ExampleBoundaryReach() {
	classify := func(_, callee *types.Func) (requestflows.Verdict, requestflows.Boundary) {
		if callee.Pkg().Path() == "example.com/tools/tools" {
			return requestflows.Cross, requestflows.Boundary{System: "Tool registry"}
		}
		return requestflows.Follow, requestflows.Boundary{}
	}
	stages := requestflows.Default(requestflows.Options{}).
		Before(requestflows.StageReach, requestflows.Dispatch("tool", requestflows.ByField("tools.Call", "Name"))).
		After(requestflows.StageReach, requestflows.BoundaryReach(classify))
	printItems(stages, "reaches:")
	// Output:
	// reaches:tool:publish->boundary:sql-database:write
	// reaches:tool:search->boundary:sql-database:call
}

// A test is a constant comparison, with its subject structurally: here, the Name field of the tools.Call parameter.
func ExampleFacts_TestsIn() {
	analysis, err := requestflows.Analyze(service, []string{"./..."})
	if err != nil {
		fmt.Println(err)
		return
	}
	run, err := analysis.Function("server.(*Server).Run")
	if err != nil {
		fmt.Println(err)
		return
	}
	name, err := analysis.Field("tools.Call", "Name")
	if err != nil {
		fmt.Println(err)
		return
	}
	for _, test := range analysis.Facts().TestsIn(run) {
		fmt.Println(test.Subject.Text, test.Subject.Field() == name, test.Values[0].Text, test.Calls[0].Name())
	}
	// Output:
	// call.Name true search search
	// call.Name true publish publish
	// call.Arguments false  validate
}

// A namespace keeps a convention's items apart from the built-in's.
func ExampleNamespace_Check() {
	fmt.Println(requestflows.Namespace("tool").ID("search"))
	fmt.Println(requestflows.Namespace("route").Check())
	// Output:
	// tool:search
	// namespace "route" is the built-in's own; name the convention's items in a namespace of their own
}
