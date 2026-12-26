package goorm

// The database/v0 extraction of the models, in the shapes the other schema built-ins write: a `table` per model, a
// `column` per column, and `constraint`s for primary keys, indexes and foreign keys. A foreign key is a GORM
// association's, or, where the ORM declares none (xorm never does), a `<table>_id` column's, inferred by its name and
// marked so.

import (
	"fmt"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor/database"
)

// evidence is the evidence kind of every item: the Go source it was read from.
const evidence = Extractor

// declaredAt is where an item the code declares was read.
func declaredAt(source string, line int) database.Origin {
	return database.NewOrigin(evidence, source, line)
}

// card is a model's table as its constraints see it: its ID and the model.
type card struct {
	id    string
	model *Model
}

func (c *card) ID() string { return c.id }

func (c *card) HasColumn(name string) bool {
	for _, column := range c.model.Columns {
		if column.Name == name {
			return true
		}
	}
	return false
}

// cardIDs are each model's card ID and label: `table:<table>`; when two models map one table, the later is
// `table:<table>/<package.Type>`, labelled with its type.
func cardIDs(models []Model) ([]string, []string) {
	claimed := map[string]bool{}
	ids, labels := make([]string, len(models)), make([]string, len(models))
	for i, model := range models {
		if !claimed[model.Table] {
			claimed[model.Table] = true
			ids[i], labels[i] = database.ItemID("table", model.Table), model.Table
			continue
		}
		goType := model.GoType()
		ids[i], labels[i] = database.ItemID("table", model.Table, goType), fmt.Sprintf("%s (%s)", model.Table, goType)
	}
	return ids, labels
}

// optional is a setting as its data writes it: its value, or null.
func optional(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func drawColumn(emitter *database.Emitter, table *card, column Column) {
	data := map[string]any{
		"type":         column.Type,
		"databaseType": optional(column.SQLType),
		"primaryKey":   column.PrimaryKey,
		"hasDefault":   column.Default != nil,
		"default":      optional(column.Default),
		"field":        column.Field,
	}
	if column.Nullable != nil {
		data["nullable"] = *column.Nullable
	}
	if column.AutoIncrement {
		data["autoIncrement"] = true
	}
	if column.Role != "" {
		data["role"] = column.Role
	}
	emitter.Column(table, column.Name, data, declaredAt(column.Source, column.Line))
}

func drawIndex(emitter *database.Emitter, table *card, index Index) {
	kind := "index"
	if index.Unique {
		kind = "unique"
	}
	discriminator := index.Name
	label := fmt.Sprintf("%s %s (%s)", kind, index.Name, strings.Join(index.Columns, ", "))
	data := map[string]any{}
	if index.Name == "" {
		discriminator = database.Stable(index.Columns)
		label = fmt.Sprintf("%s (%s)", kind, strings.Join(index.Columns, ", "))
	} else {
		data["name"] = index.Name
	}
	constraint := database.NewConstraint(kind, discriminator, label, index.Columns).WithData(data)
	emitter.Constraint(table, constraint, declaredAt(index.Source, index.Line))
}

// Extraction is the extraction's entities and relationships of models, with `<table>_id` columns linked to the table
// they name when infer.
func Extraction(models []Model, infer bool) ([]extractor.Entity, []extractor.Relationship) {
	var emitter database.Emitter
	ids, labels := cardIDs(models)
	tables := make([]*card, len(models))
	for i := range models {
		tables[i] = &card{id: ids[i], model: &models[i]}
	}
	for i, table := range tables {
		model := table.model
		tableName := "naming"
		if model.Named {
			tableName = "TableName()"
		}
		data := map[string]any{"name": model.Table, "struct": model.GoType(), "package": model.Key.Directory, "orm": model.ORM.Name(),
			"tableName": tableName}
		if !emitter.Entity("table", table.id, labels[i], data, declaredAt(model.Source, model.Line)) {
			continue
		}
		var keys []string
		for _, column := range model.Columns {
			drawColumn(&emitter, table, column)
			if column.PrimaryKey {
				keys = append(keys, column.Name)
			}
		}
		if len(keys) > 0 {
			emitter.Constraint(table, database.PrimaryKeyOn(keys), declaredAt(model.Source, model.Line))
		}
		for _, index := range model.Indexes {
			drawIndex(&emitter, table, index)
		}
	}
	byKey := map[Key]*card{}
	for _, table := range tables {
		byKey[table.model.Key] = table
	}
	keyed := map[keyedColumn]bool{}
	for _, table := range tables {
		for _, association := range table.model.Associations {
			for _, column := range drawAssociation(&emitter, table, association, byKey) {
				keyed[column] = true
			}
		}
	}
	if infer {
		// Of two given one name, or renamed to one, the later.
		given, renamed := map[string]*card{}, map[string]*card{}
		for _, table := range tables {
			given[table.model.Given] = table
			renamed[table.model.Table] = table
		}
		for _, table := range tables {
			for _, column := range table.model.Columns {
				if column.PrimaryKey || keyed[keyedColumn{table.id, column.Name}] {
					continue
				}
				target, ok := namedTable(column.Name, given, renamed)
				if !ok {
					continue
				}
				reference, ok := target.model.KeyColumn()
				if !ok {
					continue
				}
				key := foreignKey([]string{column.Name}, target, []string{reference.Name}, map[string]any{"inferred": true})
				emitter.ForeignKey(table, key, declaredAt(column.Source, column.Line).WithConfidence(extractor.Derived))
			}
		}
	}
	return emitter.Finish()
}
