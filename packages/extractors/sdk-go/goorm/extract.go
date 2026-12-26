package goorm

// The state the stages share, the files stage that fills it from the revision, and running a composition: as the
// go-orm-schema built-in does, and as an extension (a custom extractor) does.

import (
	"fmt"
	"os"
	"slices"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// Extractor is the built-in's name, which its evidence and messages name.
const Extractor = "go-orm-schema"

// Schema is the schema of the extraction a composition writes.
const Schema = "database/v0"

// authority says what the built-in reads, as its metadata.authority.
const authority = "Go struct tags of the registered xorm and GORM models, read statically by Projections"

// Limitations are what the reader always leaves out, listed in metadata.limitations.
var Limitations = []string{
	"The data model the registered structs declare, not a live database: columns come from exported fields and their xorm or gorm tags, and a database type is known only where a tag names it.",
	"Models are those passed to RegisterModel, Sync, Sync2 or AutoMigrate as new(T), &T{} or T{}, with only RegisterModel's for xorm when some file calls it (a direct Sync or Sync2 is then a schema change, such as a migration's); models registered from a slice, a variable or another module aren't found, and are listed in metadata.unresolved when the call names them. " +
		"A call counts only when it is provably made on the ORM: Sync, Sync2 and AutoMigrate on a value declared with, or obtained from, the xorm or GORM package's types, " +
		"and RegisterModel as a function of a package that imports xorm; a call on a value whose type isn't declared in the source read (a field of a struct from another module, or the result of a function that isn't Go source in the repository) is missed.",
	"Tables are named by a TableName() method that returns a string literal, else by the ORM's naming: xorm's mapper as SetMapper configures it (SnakeMapper by default), GORM's pluralized snake case (singular with SingularTable). Table prefixes and custom naming strategies aren't applied.",
	"xorm declares no foreign keys, so a <table>_id column is linked to the table it names (or GORM's plural of it), marked inferred (data.inferred, confidence derived); one named otherwise (owner_id for a user) isn't linked. GORM associations' foreign keys are declared.",
	"Embedded structs (xorm extends, GORM's embedded fields and gorm.Model) are read as the table's own columns, and one from another module is listed in metadata.unresolved; any other struct field (an xorm embedded struct without extends, such as a JSON column, or a GORM field tagged with a type or serializer) is one column.",
}

// extraction is the extraction, with a diagnostic on stderr when model references weren't resolved.
func (d *Database) extraction() extractor.Extraction {
	if len(d.Unresolved) > 0 {
		fmt.Fprintf(os.Stderr, "%d model references weren't resolved; they are listed in metadata.unresolved\n", len(d.Unresolved))
	}
	var orms []string
	for _, model := range d.Models {
		orms = append(orms, model.ORM.Name())
	}
	slices.Sort(orms)
	metadata := map[string]any{}
	for key, value := range d.Metadata {
		metadata[key] = value
	}
	unresolved := make([]any, len(d.Unresolved))
	for i, reference := range d.Unresolved {
		unresolved[i] = map[string]any{"source": reference.Source, "line": reference.Line, "reason": reference.Reason}
	}
	// Read again, so the registrations a stage of a team's own added after the files stage count.
	registering := registering(d.Sources)
	metadata["framework"] = strings.Join(slices.Compact(orms), ", ")
	metadata["authority"] = authority
	metadata["sources"] = registering
	metadata["unresolved"] = unresolved
	metadata["limitations"] = Limitations
	extraction := extractor.Extraction{Schema: Schema, Entities: d.Entities, Relationships: d.Relationships, Metadata: metadata}
	if d.discovered && len(registering) == 0 {
		extraction.Presence = extractor.Absent
		extraction.MissingInputs = []string{discovered}
	}
	if len(d.missingPaths) > 0 {
		missing := slices.Concat(extraction.MissingInputs, d.missingPaths)
		slices.Sort(missing)
		extraction.MissingInputs = slices.Compact(missing)
	}
	return extraction
}

// Extract is the extraction compose(options) makes of the revision request examines, the definition's inputs read
// into [Options] first: the built-in's, for [Default].
func Extract(request *extractor.Request, compose func(Options) Pipeline) (extractor.Extraction, error) {
	options, err := requestOptions(request)
	if err != nil {
		return extractor.Extraction{}, err
	}
	stages := compose(options)
	if err := stages.Check(); err != nil {
		return extractor.Extraction{}, err
	}
	database := NewDatabase(request)
	for _, stage := range stages {
		if err := stage.Run(database); err != nil {
			return extractor.Extraction{}, err
		}
	}
	return database.extraction(), nil
}

// Run runs compose(options) as an extractor process: it reads the request on stdin and writes the extraction on
// stdout ([extractor.Run]). The built-in is Run(Default).
func Run(compose func(Options) Pipeline) {
	extractor.Run(func(request *extractor.Request) (extractor.Extraction, error) { return Extract(request, compose) })
}
