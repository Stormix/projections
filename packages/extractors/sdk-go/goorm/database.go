package goorm

// The state the stages share, and the files stage that fills it from the revision.

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// ignored are the directories whose Go files aren't the application's: dependencies and test data.
var ignored = []string{"vendor", "testdata", "node_modules"}

// testSuffix is the suffix of a Go test file.
const testSuffix = "_test.go"

// discovered is the glob of the sources read without inputs.paths, the subject's anchor then.
const discovered = "**/*.go"

// goMod is a Go module's file, whose module directive gives the import path of the packages under its directory.
const goMod = "go.mod"

// The summaries of the files stage's failures.
const (
	unreadableSource = "A Go source file can't be read as text: save it as UTF-8"
	unreadablePath   = "A path inputs.paths names can't be read: name a directory or file within the project"
)

// Database is what stages share: the revision they read, its Go sources and modules, the models they register, and
// the entities, relationships and metadata they draw.
type Database struct {
	// Request is the extractor's request: the revision's files and the definition's inputs.
	Request *extractor.Request
	// Sources are the Go sources read, and Registering the paths of those that register models, by [StageFiles].
	Sources     []File
	Registering []string
	// Modules are the Go modules the revision's go.mod files declare, by [StageFiles].
	Modules []Module
	// Infer is whether `<table>_id` columns are linked to the table they name ([Options].InferForeignKeys), by
	// [StageEntities].
	Infer bool
	// Models are the registered models, as tables, by [StageModels].
	Models []Model
	// Unresolved are the model references not resolved, by [StageModels].
	Unresolved []Unresolved
	// Entities and Relationships are the extraction's, by [StageEntities].
	Entities      []extractor.Entity
	Relationships []extractor.Relationship
	// Metadata is more metadata of the extraction, beside its framework, sources, unresolved references and
	// limitations.
	Metadata map[string]any
	// discovered is whether the files stage discovered the sources rather than reading the paths the definition names:
	// a revision none of whose sources registers models, once every stage ran, is then absent.
	discovered bool
	// missingPaths are the paths of inputs.paths the revision lacks: missing inputs even when another is there.
	missingPaths []string
}

// NewDatabase is what stages start from for the revision request examines.
func NewDatabase(request *extractor.Request) *Database {
	return &Database{Request: request, Infer: true, Metadata: map[string]any{}}
}

// applicationSource is whether path is a Go source of the application: not a test, nor under a dependency or test
// data directory.
func applicationSource(path string) bool {
	if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, testSuffix) {
		return false
	}
	for _, segment := range strings.Split(path, "/") {
		if slices.Contains(ignored, segment) {
			return false
		}
	}
	return true
}

// under is whether path is directory, or inside it.
func under(path, directory string) bool {
	for strings.HasPrefix(directory, "./") {
		directory = directory[2:]
	}
	directory = strings.TrimRight(directory, "/")
	return directory == "" || directory == "." || path == directory || strings.HasPrefix(path, directory+"/")
}

// modulePath is the module path a go.mod declares (`module example.com/forge`, quoted or not).
func modulePath(text string) (string, bool) {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSuffix(line, "\r")
		rest, ok := strings.CutPrefix(strings.TrimSpace(line), "module")
		if !ok {
			continue
		}
		path, _, _ := strings.Cut(rest, "//")
		path = strings.Trim(strings.TrimSpace(path), "\"`")
		first, _ := utf8.DecodeRuneInString(rest)
		if path != "" && rest != "" && unicode.IsSpace(first) {
			return path, true
		}
	}
	return "", false
}

// ReadFiles is the files stage: the Go sources paths selects (nil for every application source) but those exclude
// names ([Options], each checked as its input is), the modules go.mod files declare, and which of the sources' calls
// are made on an ORM. A revision that registers no models has no schema.
func (d *Database) ReadFiles(paths, exclude []string) error {
	if paths != nil {
		if err := checkPaths(paths); err != nil {
			return err
		}
	}
	if err := checkExclude(exclude); err != nil {
		return err
	}
	files, err := d.Request.Files()
	if err != nil {
		return err
	}
	chosen := func(file string) bool {
		if !applicationSource(file) {
			return false
		}
		if paths != nil && !slices.ContainsFunc(paths, func(path string) bool { return under(file, path) }) {
			return false
		}
		return !slices.ContainsFunc(exclude, func(path string) bool { return under(file, path) })
	}
	for _, path := range files {
		if !chosen(path) {
			continue
		}
		source, err := readSource(d.Request, path)
		if err != nil {
			return failing(unreadableSource, path, err)
		}
		d.Sources = append(d.Sources, Read(path, source))
	}
	for _, path := range files {
		if path != goMod && !strings.HasSuffix(path, "/"+goMod) {
			continue
		}
		text, err := readSource(d.Request, path)
		if err != nil {
			return failing(unreadableSource, path, err)
		}
		if module, ok := moduleOf(path, text); ok {
			d.Modules = append(d.Modules, module)
		}
	}
	// Which of the sources' calls are made on an ORM, across them.
	prove(d.Sources, d.Modules)
	d.Registering = registering(d.Sources)
	// A revision that registers no models (before the application had any) has no schema: decided once every stage
	// ran, since a stage of a team's own may add the registrations a house wrapper makes.
	d.discovered = paths == nil
	if d.discovered {
		if len(d.Registering) > 0 {
			if _, err := d.Request.SubjectMatches(discovered); err != nil {
				return err
			}
		}
	} else {
		for _, path := range paths {
			exists, err := d.Request.SubjectExists(path)
			if err != nil {
				return failing(unreadablePath, "", err)
			}
			// A declared one the revision lacks is a missing input even when another is there.
			if !exists {
				d.missingPaths = append(d.missingPaths, anchorOf(path))
			}
		}
	}
	return nil
}

// moduleOf is the module a go.mod file at path declares, and whether it declares one.
func moduleOf(path, text string) (Module, bool) {
	module, ok := modulePath(text)
	if !ok {
		return Module{}, false
	}
	return Module{Directory: strings.TrimRight(strings.TrimSuffix(path, goMod), "/"), Path: module}, true
}

// ResolveModels is the models stage: each registered model, resolved through its file's imports, as a table named by
// its TableName() or its ORM's naming.
func (d *Database) ResolveModels() error {
	found := ResolveModels(d.Sources, d.Modules)
	d.Models = append(d.Models, found.Models...)
	d.Unresolved = append(d.Unresolved, found.Unresolved...)
	return nil
}

// Draw is the entities stage: each table, its columns, keys and indexes, and the foreign keys between them, with
// `<table>_id` columns linked to the table they name when infer ([Options].InferForeignKeys).
func (d *Database) Draw(infer bool) error {
	d.Infer = infer
	entities, relationships := Extraction(d.Models, infer)
	d.Entities = append(d.Entities, entities...)
	d.Relationships = append(d.Relationships, relationships...)
	return nil
}

// anchorOf is path as a missing input names it: without leading `./` or trailing `/`, as every SDK writes one.
func anchorOf(path string) string {
	for strings.HasPrefix(path, "./") {
		path = path[2:]
	}
	return strings.TrimRight(path, "/")
}

// registering is the paths of the sources that register models, in order.
func registering(sources []File) []string {
	declares := Declares(sources)
	paths := []string{}
	for _, file := range sources {
		if len(file.UnnamedRegistries) > 0 || slices.ContainsFunc(file.Registrations, declares) {
			paths = append(paths, file.Path)
		}
	}
	return paths
}
