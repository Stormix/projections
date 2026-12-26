package goorm

// A registered model's table: its name, its columns and indexes from its fields (and embedded structs' fields), read
// by its ORM's tags and naming, and GORM's associations.

import (
	"slices"
	"strings"
)

// defaultKey is the column a model's key defaults to when no field is tagged as one.
const defaultKey = "id"

func (r *resolver) model(key Key, unresolved *[]Unresolved) Model {
	found := r.structs[key]
	orm, ok := r.ormOf(found.declared)
	if !ok {
		orm = r.registered[key]
	}
	model := Model{Key: key, ORM: orm, Source: found.file.Path, Line: found.declared.Line}
	var indexes []indexEntry
	r.fields(found.file, found.declared, orm, "", "", &model, &indexes, unresolved, map[Key]bool{})
	model.Table, model.Named = r.tableName(key, orm)
	model.Given = model.Table
	// A model with no key tagged keys `id`.
	if !slices.ContainsFunc(model.Columns, func(column Column) bool { return column.PrimaryKey }) {
		for i := range model.Columns {
			if model.Columns[i].Name == defaultKey {
				model.Columns[i].PrimaryKey = true
				break
			}
		}
	}
	for i := range model.Columns {
		if model.Columns[i].PrimaryKey {
			model.Columns[i].Nullable = some(false)
		}
	}
	model.Indexes = groupIndexes(indexes)
	return model
}

// ormOf is the ORM a struct's tags are written for, when any are.
func (r *resolver) ormOf(declared *Struct) (ORM, bool) {
	for _, field := range declared.Fields {
		if field.Tag == "" {
			continue
		}
		if orm, ok := TagORM(field.Tag); ok {
			return orm, true
		}
	}
	return 0, false
}

// tableName is its table, and whether its TableName() method names it: what that method returns, else the ORM's
// name for it.
func (r *resolver) tableName(key Key, orm ORM) (string, bool) {
	if table, ok := r.tableNames[key]; ok {
		return table, true
	}
	switch {
	case orm == Xorm:
		return r.tables.Map(key.Name), false
	case r.singular:
		return GormName(key.Name), false
	default:
		return Plural(GormName(key.Name)), false
	}
}

func (r *resolver) columnName(orm ORM, field string) string {
	if orm == Xorm {
		return r.columns.Map(field)
	}
	return GormName(field)
}

// fields reads declared's fields into model, an embedded struct's (path the fields leading to it, prefix its columns'
// prefix) as its own.
func (r *resolver) fields(file *File, declared *Struct, orm ORM, path, prefix string, model *Model, indexes *[]indexEntry,
	unresolved *[]Unresolved, seen map[Key]bool) {
	for _, field := range declared.Fields {
		spec := TagSpec(field.Tag, orm)
		if spec.Skip {
			continue
		}
		base := baseType(field.Type)
		if flattens(orm, field, spec) {
			r.embedded(file, field, spec, orm, path, prefix, model, indexes, unresolved, seen)
			continue
		}
		for _, name := range fieldNames(field) {
			if name == "" || !asciiUpper([]rune(name)[0]) {
				continue
			}
			if target, ok := r.associationTarget(file, orm, spec, base); ok {
				shape := One
				if strings.HasPrefix(strings.TrimLeft(field.Type, "*"), "[]") {
					shape = Many
				}
				model.Associations = append(model.Associations, Association{Field: name, Shape: shape, Target: target, Spec: spec,
					Source: file.Path, Line: field.Line})
				continue
			}
			named := r.columnName(orm, name)
			if spec.Name != nil {
				named = *spec.Name
			}
			column := prefix + named
			nullable := spec.Nullable
			if nullable == nil && orm == Gorm && strings.HasPrefix(field.Type, "*") {
				nullable = some(true)
			}
			for _, index := range spec.Indexes {
				*indexes = append(*indexes, indexEntry{index.Name, index.Unique, column, file.Path, field.Line})
			}
			model.Columns = append(model.Columns, Column{Name: column, Field: path + name, Type: field.Type, SQLType: spec.SQLType,
				PrimaryKey: spec.PrimaryKey, AutoIncrement: spec.AutoIncrement, Nullable: nullable, Default: spec.Default, Role: spec.Role,
				Source: file.Path, Line: field.Line})
		}
	}
}

// fieldNames are a field's names: an embedded field's is its type's name without package or pointer (`*db.Config` is
// `Config`).
func fieldNames(field Field) []string {
	if len(field.Names) > 0 {
		return field.Names
	}
	base := baseType(field.Type)
	return []string{base[strings.LastIndexByte(base, '.')+1:]}
}

// baseType is a field type without pointers and slices: `[]*Order` is `Order`.
func baseType(goType string) string {
	return strings.TrimLeft(goType, "*[]")
}

// groupIndexes are the indexes from each column's tag: those sharing a name are one, in field order; an unnamed one
// is its column's own.
func groupIndexes(entries []indexEntry) []Index {
	var indexes []Index
	for _, entry := range entries {
		found := -1
		for i := range indexes {
			if entry.name != "" && indexes[i].Name == entry.name {
				found = i
				break
			}
		}
		if found >= 0 {
			indexes[found].Unique = indexes[found].Unique || entry.unique
			indexes[found].Columns = append(indexes[found].Columns, entry.column)
			continue
		}
		indexes = append(indexes, Index{Name: entry.name, Unique: entry.unique, Columns: []string{entry.column}, Source: entry.source,
			Line: entry.line})
	}
	return indexes
}
