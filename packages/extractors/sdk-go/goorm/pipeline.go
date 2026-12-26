package goorm

// Stages: the steps that turn a revision's registered models into the extraction. Default is the go-orm-schema
// built-in; an extension is Default with stages of its own put before or after a named one, or one replaced.

import (
	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor/pipeline"
)

// The default stages' names, in the order Default runs them.
const (
	// StageFiles reads the Go sources and the modules go.mod files declare.
	StageFiles = "go-orm-schema/files"
	// StageModels resolves the registered models into tables, named by their TableName() or their ORM's naming.
	StageModels = "go-orm-schema/models"
	// StageConventions applies the definition's conventions (inputs.conventions) to the models: nothing without them.
	StageConventions = "go-orm-schema/conventions"
	// StageEntities draws each table, its columns, keys and indexes, and the foreign keys between them, as entities.
	StageEntities = "go-orm-schema/entities"
)

// Stage is one named step of a composition, over the Database the stages share.
type Stage = pipeline.Stage[Database]

// Pipeline is an ordered composition: one naming a stage it lacks, or with two stages of one name, fails before any
// stage runs.
type Pipeline = pipeline.Pipeline[Database]

// Files is the files stage ([StageFiles]): the Go sources paths selects (nil for every application source) but those
// exclude names, and the modules.
func Files(paths, exclude []string) Stage {
	return Stage{Name: StageFiles, Run: func(database *Database) error { return database.ReadFiles(paths, exclude) }}
}

// ModelsStage is the models stage ([StageModels]): each registered model, resolved, as a table.
func ModelsStage() Stage {
	return Stage{Name: StageModels, Run: func(database *Database) error { return database.ResolveModels() }}
}

// Conventions is the conventions stage ([StageConventions]): the table naming rule naming ([Options].Naming, read and
// checked by [ReadConventions]), applied; nothing without one.
func Conventions(naming Rule) Stage {
	return Stage{Name: StageConventions, Run: func(database *Database) error {
		if naming == nil {
			return nil
		}
		return applyRule(naming, database)
	}}
}

// Entities is the entities stage ([StageEntities]): each table, its columns, keys and indexes, and the foreign keys
// between them, inferred ones only when infer ([Options].InferForeignKeys).
func Entities(infer bool) Stage {
	return Stage{Name: StageEntities, Run: func(database *Database) error { return database.Draw(infer) }}
}

// Default is the go-orm-schema built-in: its stages, in order, given options.
func Default(options Options) Pipeline {
	return Pipeline{
		Files(options.Paths, options.Exclude),
		ModelsStage(),
		Conventions(options.Naming),
		Entities(options.InferForeignKeys),
	}
}
