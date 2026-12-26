package requestflows

// Running a composition: as the go-request-flows built-in does, and as an extension (a custom extractor) does.

import (
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/goprogram"
)

// Schema is the schema of the extraction a composition writes.
const Schema = "architecture/v0"

// Limitations are what the built-in's analysis always leaves out, listed first in metadata.limitations.
var Limitations = []string{
	"Routes are those registered with a constant path through net/http, chi, gorilla/mux, gin, echo or fiber; a path built at run time is shown as the expression in braces, and routes registered by reflection or from configuration aren't found.",
	"Router values are followed through variables, fields, parameters, results and interface methods without regard to order, so a router passed to the same function from two places gets both prefixes; middleware added with Use applies to every route of its router (below its prefix, for fiber), wherever it was registered.",
	"Flows follow static calls, function values the code refers to (a closure or method value is taken to run), interface calls resolved to every module type that implements the interface in the packages the serving main packages import, " +
		"and calls through a struct field, a package variable, a module function's parameter or a constructor's http.Handler result to everything the module stores, passes or returns there; " +
		"a call through a function-typed local reaches the module functions assigned to it, and other calls through locals, and reflection, aren't followed.",
	"A flow ends where it leaves the module at a known client library; the module's own packages are followed only where inputs.patterns matches them. An HTTP client call names the host of a constant URL among its arguments, or else of those the calling function spells, " +
		"or else of the one its package spells, and never a host on this machine (localhost, 127.0.0.1, ::1); a package whose name ends in test is test support and skipped.",
	"A function with one caller in its own package is folded into that caller; a call reads or writes a store by its client method's name (an unrecognized method only calls), and a feature flag is named only by a constant key; a package-level variable's initializer isn't followed.",
}

// Build runs a pipeline over analysis, whose module is in root (the directory evidence is relative to), and returns the
// extraction: its items, and metadata naming the module, the router libraries, what each entry point reaches and the
// limitations. An Analysis serves one Build, since stages such as FlagChecks mark it.
func Build(analysis *Analysis, root string, options Options, stages Pipeline) (extractor.Extraction, error) {
	if err := stages.Check(); err != nil {
		return extractor.Extraction{}, err
	}
	if analysis.used {
		return extractor.Extraction{}, fmt.Errorf("this Analysis already served a Build: call Analyze again for another composition")
	}
	analysis.used = true
	absolute, err := filepath.Abs(root)
	if err != nil {
		return extractor.Extraction{}, err
	}
	cx := &Context{Analysis: analysis, Options: options, Graph: NewGraph(), Metadata: map[string]any{}, frameworks: map[string]bool{},
		root: absolute}
	for _, stage := range stages {
		if err := cx.run(stage); err != nil {
			return extractor.Extraction{}, err
		}
	}
	// Every entry point is an item, whatever the stages drew: a composition without the reach stage (boundary reach
	// alone) still relates its entry points.
	for _, entry := range cx.entries {
		if err := cx.drawEntry(entry); err != nil {
			return extractor.Extraction{}, err
		}
	}
	return cx.extraction(), nil
}

// run runs stage, its failure (or panic) an error naming it.
func (cx *Context) run(stage Stage) (err error) {
	if stage.Run == nil {
		return fmt.Errorf("stage %q has no Run function", stage.Name)
	}
	defer func() {
		if recovered := recover(); recovered != nil {
			err = fmt.Errorf("stage %q failed: %v", stage.Name, recovered)
		}
	}()
	if err := stage.Run(cx); err != nil {
		return fmt.Errorf("stage %q: %w", stage.Name, err)
	}
	return nil
}

// extraction is what the stages drew, as an extraction, its evidence relative to the project root.
func (cx *Context) extraction() extractor.Extraction {
	var entities []extractor.Entity
	for _, e := range cx.Graph.Entities() {
		entity := *e
		if cx.Options.Module != "" {
			evidence := make([]extractor.Evidence, len(entity.Evidence))
			for i, item := range entity.Evidence {
				item.Source = cx.Options.Module + "/" + strings.TrimPrefix(item.Source, "./")
				evidence[i] = item
			}
			entity.Evidence = evidence
		}
		entities = append(entities, entity)
	}
	var relationships []extractor.Relationship
	for _, r := range cx.Graph.Relationships() {
		relationships = append(relationships, *r)
	}
	frameworks := sortedKeys(cx.frameworks)
	metadata := map[string]any{"ecosystem": "go", "module": cx.Module(), "frameworks": frameworks}
	for key, value := range cx.Metadata {
		metadata[key] = value
	}
	if _, ok := metadata["reaches"]; !ok {
		metadata["reaches"] = map[string]any{}
	}
	metadata["limitations"] = append(append([]string{}, Limitations...), cx.Limitations()...)
	return extractor.Extraction{Schema: Schema, Entities: entities, Relationships: relationships, Metadata: metadata,
		Volatile: cx.volatile, Presence: extractor.Present}
}

// Extract is a composition's extraction of the project the request names: absent when the revision has no module (its
// go.mod, or at the root a go.work) or none of the patterns' directories, else compose(options) run over the module,
// following only the patterns whose directories exist. visitors see each package's syntax as it loads.
func Extract(request *extractor.Request, compose func(Options) Pipeline, visitors ...goprogram.Visitor) (extractor.Extraction, error) {
	options, err := ReadOptions(request)
	if err != nil {
		return extractor.Extraction{}, err
	}
	// The composition is checked before the module loads, so its own failure comes first.
	// The composition and its stages see options of their own, so what they change doesn't change what loads.
	composed := options.own()
	stages := compose(composed)
	if err := stages.Check(); err != nil {
		return extractor.Extraction{}, err
	}
	absent := extractor.Extraction{Schema: Schema, Metadata: map[string]any{"ecosystem": "go", "limitations": Limitations}}
	manifest := "go.mod"
	if options.Module != "" {
		manifest = options.Module + "/go.mod"
	}
	found, err := request.SubjectExists(manifest)
	if err != nil {
		return extractor.Extraction{}, err
	}
	if !found && options.Module == "" {
		if found, err = request.SubjectExists("go.work"); err != nil {
			return extractor.Extraction{}, err
		}
	}
	if !found {
		return absent, nil
	}
	// The directory, repository-relative and cleaned (`./api/.` is `api`), as the project's file list names it and as
	// MissingInputs names a missing anchor.
	inRepository := func(relative string) string {
		if options.Module != "" {
			relative = options.Module + "/" + relative
		}
		return path.Clean(relative)
	}
	var present, missing []string
	for _, pattern := range options.Patterns {
		// `./pkg/...` and `./pkg` name a directory; a revision without it (before it was added) has no packages there.
		// Import paths aren't checked.
		directory := strings.TrimSuffix(pattern, "/...")
		local := directory == "." || strings.HasPrefix(directory, "./")
		if !local {
			present = append(present, pattern)
			continue
		}
		exists, err := request.SubjectExists(inRepository(directory))
		if err != nil {
			return extractor.Extraction{}, err
		}
		if exists {
			present = append(present, pattern)
		} else {
			missing = append(missing, inRepository(directory))
		}
	}
	if len(present) == 0 {
		absent.Presence = extractor.Absent
		return absent, nil
	}
	root, err := request.Root()
	if err != nil {
		return extractor.Extraction{}, err
	}
	directory := filepath.Join(root, filepath.FromSlash(options.Module))
	analysis, err := Analyze(directory, present, visitors...)
	if err != nil {
		return extractor.Extraction{}, failing("Go can't load the packages inputs.patterns names: fix the patterns, or the problem the first error names", err)
	}
	extraction, err := Build(analysis, directory, composed, stages)
	// A declared directory the revision lacks is a missing input even when another pattern's is there.
	if len(missing) > 0 {
		extraction.MissingInputs = slices.Sorted(slices.Values(slices.Concat(extraction.MissingInputs, missing)))
		extraction.MissingInputs = slices.Compact(extraction.MissingInputs)
	}
	return extraction, err
}

// failing is err reported as failing for summary, its message the first error's, unless it already reports a failure,
// whose summary is the more precise.
func failing(summary string, err error) error {
	var failed *extractor.Failed
	if errors.As(err, &failed) {
		return err
	}
	return extractor.Fail(summary, &extractor.Diagnostic{Message: err.Error()})
}

// Run runs a composition as an extractor process: it reads the request on stdin and writes the extraction on stdout
// (see extractor.Run). The go-request-flows built-in is Run(Default); an extension passes Default with stages of its
// own, and visitors for syntax facts of its own.
func Run(compose func(Options) Pipeline, visitors ...goprogram.Visitor) {
	extractor.Run(func(request *extractor.Request) (extractor.Extraction, error) {
		return Extract(request, compose, visitors...)
	})
}
