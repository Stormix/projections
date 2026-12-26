package goorm

// The models the code registers, as tables: each registered struct resolved through its file's imports, its fields
// (and embedded structs' fields) read as columns, keys and indexes by its ORM's tags and naming, and GORM's
// associations.

import (
	"fmt"
	"slices"
	"strings"
)

// Key is a struct's identity: its package's directory and its name.
type Key struct {
	Directory string
	Name      string
}

// Column is a table's column.
type Column struct {
	Name string
	// Field is the Go field it is read from (`Owner.ID` for an embedded struct's).
	Field string
	// Type is the field's Go type as written.
	Type          string
	SQLType       *string
	PrimaryKey    bool
	AutoIncrement bool
	Nullable      *bool
	Default       *string
	// Role is what the ORM writes into it itself ("" for nothing): `created`, `updated`, `deleted` or `version`.
	Role   string
	Source string
	Line   int
}

// Index is a table's index: a name when its tags give one ("" for none), whether it is unique, and its columns.
type Index struct {
	Name    string
	Unique  bool
	Columns []string
	Source  string
	Line    int
}

// Shape is how many of its target a GORM association holds.
type Shape int

const (
	// One is one T or *T: GORM's belongs-to, or has-one when the key is on the other model.
	One Shape = iota
	// Many is []T: GORM's has-many, or many-to-many with a many2many join table.
	Many
)

// Association is a GORM association field.
type Association struct {
	Field  string
	Shape  Shape
	Target Key
	Spec   Spec
	Source string
	Line   int
}

// Model is a registered model, as a table.
type Model struct {
	Key   Key
	ORM   ORM
	Table string
	// Named is whether a TableName() method names the table, rather than the ORM's naming.
	Named bool
	// Given is the table as its TableName() or the ORM's naming names it, before any stage renames it: a `<name>_id`
	// column is linked to the table by this name too, so a team's naming strategy keeps the foreign keys inferred.
	Given        string
	Columns      []Column
	Indexes      []Index
	Associations []Association
	Source       string
	Line         int
}

// GoType is the Go type, `<package>.<Name>`, by its directory's last segment.
func (m Model) GoType() string {
	pkg := m.Key.Directory[strings.LastIndexByte(m.Key.Directory, '/')+1:]
	if pkg == "" {
		return m.Key.Name
	}
	return pkg + "." + m.Key.Name
}

// ColumnOfField is the column read from the Go field field, if there is one.
func (m Model) ColumnOfField(field string) (Column, bool) {
	for _, column := range m.Columns {
		if column.Field == field {
			return column, true
		}
	}
	return Column{}, false
}

// KeyColumn is its primary key, when it is one column.
func (m Model) KeyColumn() (Column, bool) {
	var keys []Column
	for _, column := range m.Columns {
		if column.PrimaryKey {
			keys = append(keys, column)
		}
	}
	if len(keys) != 1 {
		return Column{}, false
	}
	return keys[0], true
}

// Unresolved is a model reference not resolved: where, and why.
type Unresolved struct {
	Source string
	Line   int
	Reason string
}

// Models is every model and what couldn't be resolved.
type Models struct {
	Models     []Model
	Unresolved []Unresolved
}

// Module is a Go module: its directory in the repository ("" at the root) and its module path, from its go.mod.
type Module struct {
	Directory string
	Path      string
}

// declaration is a struct and the file that declares it.
type declaration struct {
	file     *File
	declared *Struct
}

// indexEntry is a column's place in an index, as its tag gives it.
type indexEntry struct {
	name   string
	unique bool
	column string
	source string
	line   int
}

type resolver struct {
	structs map[Key]declaration
	// tableNames are each TableName() method's table, by its package's directory and its receiver, whichever file
	// declares it.
	tableNames  map[Key]string
	directories []string
	modules     []Module
	tables      Mapper
	columns     Mapper
	singular    bool
	registered  map[Key]ORM
}

// xormMappers are xorm's table and column mappers, as the code sets them: SetMapper sets both, SetTableMapper and
// SetColumnMapper one each; a later call wins. SnakeMapper, xorm's default, for either the code doesn't set.
func xormMappers(files []File) (Mapper, Mapper) {
	tables, columns := Snake, Snake
	for _, file := range files {
		for _, call := range file.Mappers {
			mapper, ok := MapperNamed(call.Name)
			if !ok {
				continue
			}
			if call.Target == MapperTables || call.Target == MapperBoth {
				tables = mapper
			}
			if call.Target == MapperColumns || call.Target == MapperBoth {
				columns = mapper
			}
		}
	}
	return tables, columns
}

// ResolveModels is the models files register, as tables, resolved through their imports and modules, and what
// couldn't be resolved.
func ResolveModels(files []File, modules []Module) Models {
	tables, columns := xormMappers(files)
	r := resolver{
		structs:    map[Key]declaration{},
		tableNames: map[Key]string{},
		modules:    modules,
		tables:     tables,
		columns:    columns,
		registered: map[Key]ORM{},
	}
	for i := range files {
		file := &files[i]
		if !slices.Contains(r.directories, file.Directory) {
			r.directories = append(r.directories, file.Directory)
		}
		r.singular = r.singular || file.SingularTables
		for j := range file.Structs {
			r.structs[Key{file.Directory, file.Structs[j].Name}] = declaration{file, &file.Structs[j]}
		}
		for receiver, table := range file.TableNames {
			r.tableNames[Key{file.Directory, receiver}] = table.Table
		}
	}
	var unresolved []Unresolved
	var order []Key
	declares := Declares(files)
	for i := range files {
		file := &files[i]
		for _, line := range file.UnnamedRegistries {
			unresolved = append(unresolved, Unresolved{file.Path, line,
				"calls RegisterModel with no model named as new(T), &T{} or T{}, so its models aren't read"})
		}
		for _, registration := range file.Registrations {
			if !declares(registration) {
				continue
			}
			key, ok := r.resolve(file, registration.Qualifier, registration.Name)
			if _, declared := r.structs[key]; !ok || !declared {
				name := registration.Name
				if registration.Qualifier != "" {
					name = registration.Qualifier + "." + name
				}
				unresolved = append(unresolved, Unresolved{file.Path, registration.Line,
					fmt.Sprintf("registers %s, which no Go file read declares as a struct", name)})
				continue
			}
			if _, seen := r.registered[key]; !seen {
				order = append(order, key)
				r.registered[key] = registration.ORM
			}
		}
	}
	models := make([]Model, 0, len(order))
	for _, key := range order {
		models = append(models, r.model(key, &unresolved))
	}
	return Models{Models: models, Unresolved: unresolved}
}

// resolve is the struct a type name in file names: in its own package, or the imported package qualifier names.
func (r *resolver) resolve(file *File, qualifier, name string) (Key, bool) {
	if qualifier == "" {
		return Key{file.Directory, name}, true
	}
	path, ok := file.Imports[qualifier]
	if !ok {
		return Key{}, false
	}
	directory, ok := r.packageDirectory(path)
	return Key{directory, name}, ok
}

// packageDirectory is the directory of the package an import path names, with r's modules and directories.
func (r *resolver) packageDirectory(path string) (string, bool) {
	return packageDirectory(path, r.modules, r.directories)
}

// packageDirectory is the directory of the package an import path names: under the module of modules whose path it
// starts with (the longest such), else the directory of directories the import path ends with, the longest such (one
// of a length, so their order doesn't matter).
func packageDirectory(path string, modules []Module, directories []string) (string, bool) {
	var module *Module
	for i := range modules {
		candidate := &modules[i]
		if (path == candidate.Path || strings.HasPrefix(path, candidate.Path+"/")) && (module == nil || len(candidate.Path) >= len(module.Path)) {
			module = candidate
		}
	}
	if module != nil {
		inner := strings.TrimLeft(path[len(module.Path):], "/")
		switch {
		case module.Directory == "":
			return inner, true
		case inner == "":
			return module.Directory, true
		default:
			return module.Directory + "/" + inner, true
		}
	}
	found, ok := "", false
	for _, directory := range directories {
		if directory != "" && (path == directory || strings.HasSuffix(path, "/"+directory)) && (!ok || len(directory) >= len(found)) {
			found, ok = directory, true
		}
	}
	return found, ok
}
