package publicapi

// Running a composition: as the go-public-api built-in does, and as an extension (a custom extractor) does.

import (
	"errors"
	"fmt"
	"maps"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/goprogram"
)

// Schema is the schema of the extraction a composition writes.
const Schema = "api/v0"

// Ecosystem is the extraction's metadata.ecosystem.
const Ecosystem = "go"

// AnalysisText says what the built-in reads, as its metadata.analysis.
const AnalysisText = "`go/types` exported package-level declarations, method sets and selectable fields of importable packages"

// Build runs a pipeline over analysis, whose module is in options.Module below root (the directory evidence is relative to),
// and returns the extraction: a `package`, `constant`, `variable`, `function`, `type`, `method` or `field` entity for
// each declaration, a `contains` relationship from each to its parent, and metadata naming the ecosystem and the
// analysis. An Analysis serves one Build.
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
	api := &API{Analysis: analysis, Options: options, Metadata: map[string]any{}, root: absolute, byID: map[string]*Declaration{}}
	for _, stage := range stages {
		if err := api.run(stage); err != nil {
			return extractor.Extraction{}, err
		}
	}
	return api.extraction(), nil
}

// run runs stage, its failure (or panic) an error naming it.
func (a *API) run(stage Stage) (err error) {
	if stage.Run == nil {
		return fmt.Errorf("stage %q has no Run function", stage.Name)
	}
	defer func() {
		if recovered := recover(); recovered != nil {
			err = fmt.Errorf("stage %q failed: %v", stage.Name, recovered)
		}
	}()
	if err := stage.Run(a); err != nil {
		return fmt.Errorf("stage %q: %w", stage.Name, err)
	}
	return nil
}

// extraction is the API as an extraction, its evidence relative to the project root.
func (a *API) extraction() extractor.Extraction {
	// Empty rather than nil, so a module of only `main` or internal packages has no items rather than none written.
	entities := []extractor.Entity{}
	relationships := []extractor.Relationship{}
	for _, d := range a.declarations {
		data := maps.Clone(d.Data)
		if data == nil {
			data = map[string]any{}
		}
		data["signature"] = d.Signature
		data["contract"] = d.Contract
		evidence := a.Evidence(d.Position)
		if a.Options.Module != "" {
			for i := range evidence {
				evidence[i].Source = a.Options.Module + "/" + strings.TrimPrefix(evidence[i].Source, "./")
			}
		}
		entities = append(entities, extractor.Entity{ID: d.ID, Kind: d.Kind, Label: d.Label, Data: data, Evidence: evidence,
			Confidence: extractor.Authoritative})
		if d.Parent != "" {
			relationships = append(relationships, extractor.Relationship{ID: "contains:" + d.Parent + "->" + d.ID, Kind: "contains",
				From: d.Parent, To: d.ID, Confidence: extractor.Authoritative})
		}
	}
	metadata := map[string]any{}
	maps.Copy(metadata, a.Metadata)
	metadata["ecosystem"] = Ecosystem
	metadata["analysis"] = AnalysisText
	return extractor.Extraction{Schema: Schema, Entities: entities, Relationships: relationships, Metadata: metadata,
		Presence: extractor.Present}
}

// Extract is a composition's extraction of the project the request names: absent when the revision has no module (its
// go.mod, or at the root a go.work) or none of the patterns' directories, else compose(options) run over the module,
// loading only the patterns whose directories exist. visitors see each package's syntax as it loads.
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
	absent := extractor.Extraction{Schema: Schema, Metadata: map[string]any{"ecosystem": Ecosystem}}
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
	present, missing, err := presentPatterns(request, options)
	if err != nil {
		return extractor.Extraction{}, err
	}
	// None of the selected packages is there: the API is absent, even in a module that is.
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
	extraction.MissingInputs = sortedUnion(extraction.MissingInputs, missing)
	return extraction, err
}

// sortedUnion is the inputs of given and missing, each once, in byte order.
func sortedUnion(given, missing []string) []string {
	if len(missing) == 0 {
		return given
	}
	union := slices.Concat(given, missing)
	slices.Sort(union)
	return slices.Compact(union)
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

// presentPatterns are the patterns whose directories the revision has, as written, and the directories it lacks.
// `./pkg/...` and `./pkg` name a directory; a revision without it (before it was added) has no packages there. Import
// paths aren't checked.
func presentPatterns(request *extractor.Request, options Options) (present, missing []string, err error) {
	// The directory, repository-relative and cleaned (`./api/.` is `api`), as the project's file list names it.
	inRepository := func(relative string) string {
		if options.Module != "" {
			relative = options.Module + "/" + relative
		}
		return path.Clean(relative)
	}
	for _, pattern := range options.Patterns {
		directory := strings.TrimSuffix(pattern, "/...")
		local := directory == "." || strings.HasPrefix(directory, "./")
		if !local {
			present = append(present, pattern)
			continue
		}
		exists, err := request.SubjectExists(inRepository(directory))
		if err != nil {
			return nil, nil, err
		}
		if exists {
			present = append(present, pattern)
		} else {
			missing = append(missing, inRepository(directory))
		}
	}
	return present, missing, nil
}

// Run runs a composition as an extractor process: it reads the request on stdin and writes the extraction on stdout
// (see extractor.Run). The go-public-api built-in is Run(Default); an extension passes Default with stages of its
// own, and visitors for syntax facts of its own.
func Run(compose func(Options) Pipeline, visitors ...goprogram.Visitor) {
	extractor.Run(func(request *extractor.Request) (extractor.Extraction, error) {
		return Extract(request, compose, visitors...)
	})
}
