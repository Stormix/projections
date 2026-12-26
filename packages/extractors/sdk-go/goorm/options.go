package goorm

// The built-in's inputs, read once from the definition ([ReadOptions]) into the typed Options a composition is built
// from: the only place that reads inputs, so each stage gets its part when it's created, never while it runs.

import (
	"fmt"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// Options are the built-in's inputs: the files stage takes the paths and exclusions, the conventions stage the naming
// rule and the entities stage whether to infer foreign keys ([Files], [Conventions], [Entities]). The zero value but
// InferForeignKeys is the default: [DefaultOptions].
type Options struct {
	// Paths is inputs.paths (a single path as a list of one), as written: the directories and files whose models are
	// read, at least one; nil reads every application source.
	Paths []string
	// Exclude is inputs.exclude (a single path as a list of one), as written: the directories and files left out.
	Exclude []string
	// InferForeignKeys is inputs.inferForeignKeys: whether `<table>_id` columns are linked to the table they name.
	InferForeignKeys bool
	// Naming is inputs.conventions' table naming rule, read and checked ([ReadConventions]); nil keeps the ORM's names.
	Naming Rule
}

// DefaultOptions are the options of a definition without inputs: every application source read, tables named as the
// ORM names them, and foreign keys inferred.
func DefaultOptions() Options {
	return Options{InferForeignKeys: true}
}

// The summaries of the inputs' failures.
const (
	inferSummary = "inputs.inferForeignKeys isn't true or false: set it to one of them, or leave it out to infer foreign keys"
	inferError   = "inputs.inferForeignKeys must be true or false"
	noPaths      = "inputs.paths names nothing: name at least one directory or file, or leave it out to read every Go source"
	noPathsError = "inputs.paths must name at least one directory or file"
)

// ReadOptions is the built-in's options, read from a definition's inputs, failing as the built-in does on an invalid
// one: the paths, the exclusions, whether to infer foreign keys, then the conventions.
func ReadOptions(inputs map[string]any) (Options, error) {
	options := DefaultOptions()
	paths, err := listed(inputs, "paths")
	if err != nil {
		return Options{}, err
	}
	if paths != nil {
		if err := checkPaths(paths); err != nil {
			return Options{}, err
		}
	}
	options.Paths = paths
	exclude, err := listed(inputs, "exclude")
	if err != nil {
		return Options{}, err
	}
	if err := checkExclude(exclude); err != nil {
		return Options{}, err
	}
	options.Exclude = exclude
	if value, ok := inputs["inferForeignKeys"]; ok {
		infer, isBool := value.(bool)
		if !isBool {
			return Options{}, extractor.Fail(inferSummary, &extractor.Diagnostic{Message: inferError})
		}
		options.InferForeignKeys = infer
	}
	naming, problems := ReadConventions(inputs)
	if len(problems) > 0 {
		return Options{}, problems.Invalid()
	}
	options.Naming = naming
	return options, nil
}

// requestOptions is the options of the definition request runs.
func requestOptions(request *extractor.Request) (Options, error) {
	return ReadOptions(request.Inputs())
}

// listed is the input name, a list of paths or a single one as a list of one; nil when the definition doesn't set it.
func listed(inputs map[string]any, name string) ([]string, error) {
	value, ok := inputs[name]
	if !ok {
		return nil, nil
	}
	label := "inputs." + name
	if path, ok := value.(string); ok {
		return []string{path}, nil
	}
	items, ok := value.([]any)
	if !ok {
		return nil, invalidPaths(name, label+" must be an array")
	}
	paths := make([]string, 0, len(items))
	for _, item := range items {
		path, ok := item.(string)
		if !ok {
			return nil, invalidPaths(name, label+" must be a nonempty string")
		}
		if err := checkText(path, label); err != nil {
			return nil, invalidPaths(name, err.Error())
		}
		paths = append(paths, path)
	}
	return paths, nil
}

// checkText fails when text isn't a nonempty string without NULs, as the input label's must be.
func checkText(text, label string) error {
	if strings.TrimSpace(text) == "" || strings.ContainsRune(text, 0) {
		return fmt.Errorf("%s must be a nonempty string without NULs", label)
	}
	return nil
}

// checkPaths fails unless paths names at least one directory or file, each a nonempty string without NULs, as
// inputs.paths must (a single path as a list of one). The files stage checks them so too.
func checkPaths(paths []string) error {
	if err := entries(paths, "paths"); err != nil {
		return err
	}
	if len(paths) == 0 {
		return extractor.Fail(noPaths, &extractor.Diagnostic{Message: noPathsError})
	}
	return nil
}

// checkExclude fails unless each of exclude is a nonempty string without NULs, as inputs.exclude's must be. The files
// stage checks them so too.
func checkExclude(exclude []string) error {
	return entries(exclude, "exclude")
}

// entries fails unless each of values is a nonempty string without NULs, as an entry of the input name must be.
func entries(values []string, name string) error {
	for _, value := range values {
		if err := checkText(value, "inputs."+name); err != nil {
			return invalidPaths(name, err.Error())
		}
	}
	return nil
}

// invalidPaths is the failure of an input name (`paths` or `exclude`) that isn't a list of paths, for what's wrong.
func invalidPaths(name, wrong string) error {
	return extractor.Fail(fmt.Sprintf("inputs.%s isn't a list of paths: name each directory or file, relative to the project", name),
		&extractor.Diagnostic{Message: wrong})
}
