package goorm

// Fields that aren't one column each: embedded structs, whose fields are the table's own (gorm.Model's among them),
// and GORM's associations, which are foreign keys.

import (
	"fmt"
	"slices"
	"strings"
)

// valueTypes are Go types that hold one value, though they are structs: never an association or embedded table.
var valueTypes = []string{"time.Time", "sql.NullString", "sql.NullInt64", "sql.NullTime", "decimal.Decimal", "gorm.DeletedAt"}

// gormModelField is a field GORM's embedded gorm.Model adds: name, type, primary key, role and whether it is indexed.
type gormModelField struct {
	name, goType string
	primaryKey   bool
	role         string
	indexed      bool
}

// gormModel are the fields gorm.Model adds.
var gormModel = []gormModelField{
	{"ID", "uint", true, "", false},
	{"CreatedAt", "time.Time", false, "created", false},
	{"UpdatedAt", "time.Time", false, "updated", false},
	{"DeletedAt", "gorm.DeletedAt", false, "deleted", true},
}

// embedded reads an embedded struct's fields, as the table's own: GORM's gorm.Model, or a struct the repository
// declares.
func (r *resolver) embedded(file *File, field Field, spec Spec, orm ORM, path, prefix string, model *Model, indexes *[]indexEntry,
	unresolved *[]Unresolved, seen map[Key]bool) {
	base := baseType(field.Type)
	if spec.Prefix != nil {
		prefix += *spec.Prefix
	}
	if base == "gorm.Model" {
		for _, added := range gormModel {
			column := prefix + GormName(added.name)
			if added.indexed {
				*indexes = append(*indexes, indexEntry{"", false, column, file.Path, field.Line})
			}
			model.Columns = append(model.Columns, Column{Name: column, Field: path + added.name, Type: added.goType,
				PrimaryKey: added.primaryKey, AutoIncrement: added.primaryKey, Role: added.role, Source: file.Path, Line: field.Line})
		}
		return
	}
	qualifier, name, qualified := strings.Cut(base, ".")
	if !qualified {
		qualifier, name = "", base
	}
	key, ok := r.resolve(file, qualifier, name)
	inner, declared := r.structs[key]
	if !ok || !declared {
		*unresolved = append(*unresolved, Unresolved{file.Path, field.Line, fmt.Sprintf("embeds %s, which no Go file read declares", base)})
		return
	}
	if seen[key] {
		return
	}
	seen[key] = true
	if len(field.Names) > 0 {
		path += field.Names[0] + "."
	}
	r.fields(inner.file, inner.declared, orm, path, prefix, model, indexes, unresolved, seen)
	delete(seen, key)
}

// associationTarget is the registered model a GORM field's base type names, when it is one and GORM reads the field as
// an association: not when its tag gives it a type or a serializer, which GORM stores in one column.
func (r *resolver) associationTarget(file *File, orm ORM, spec Spec, base string) (Key, bool) {
	if orm != Gorm || spec.Typed() || slices.Contains(valueTypes, base) {
		return Key{}, false
	}
	qualifier, name, qualified := strings.Cut(base, ".")
	if !qualified {
		qualifier, name = "", base
	}
	key, ok := r.resolve(file, qualifier, name)
	if !ok {
		return Key{}, false
	}
	_, registered := r.registered[key]
	return key, registered
}

// flattens is whether the ORM reads a field's struct as the table's own columns. xorm does only for `extends`: any
// other field, embedded or not, is one column (a struct tagged JSON is stored encoded in it). GORM does for `embedded`
// and for every embedded field.
func flattens(orm ORM, field Field, spec Spec) bool {
	return spec.Embed || (len(field.Names) == 0 && orm == Gorm)
}
