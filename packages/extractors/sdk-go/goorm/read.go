package goorm

// What a Go file says about its models: its package and imports, its struct types and their fields, the TableName()
// methods that name their tables, the calls that may register models with an ORM or configure its naming, each with
// the expression it's called on, and the names it gives the ORM's values. Which of those calls are made on the ORM is
// decided across files, by the proof (proof.go).

import (
	"strings"
)

// ORM is an ORM whose models this reads.
type ORM int

const (
	Xorm ORM = iota
	Gorm
)

// Name is the ORM's name, as the extraction writes it: `xorm` or `gorm`.
func (o ORM) Name() string {
	if o == Gorm {
		return "gorm"
	}
	return "xorm"
}

// registrations are the calls that register models, and the ORM each is: xorm's RegisterModel (Gitea's
// db.RegisterModel wraps it), Sync and Sync2, and GORM's AutoMigrate. A call counts only when the proof shows it's made
// on that ORM.
var registrations = map[string]ORM{
	"RegisterModel": Xorm,
	"Sync":          Xorm,
	"Sync2":         Xorm,
	"AutoMigrate":   Gorm,
}

// MapperTarget is what an xorm mapper call names: tables, columns, or both.
type MapperTarget int

const (
	MapperTables MapperTarget = iota
	MapperColumns
	MapperBoth
)

// mapperCalls are the calls that set xorm's name mappers, and what each names.
var mapperCalls = map[string]MapperTarget{
	"SetMapper":       MapperBoth,
	"SetTableMapper":  MapperTables,
	"SetColumnMapper": MapperColumns,
}

// tableNameMethod is the method that names a model's table.
const tableNameMethod = "TableName"

// registry is the registration call that keeps the application's list of xorm models (a db.RegisterModel wrapper), as
// against the calls that create or alter tables (Sync, Sync2).
const registry = "RegisterModel"

// Field is a struct field: its names (none for an embedded field), its type as written, and its tag ("" for none).
type Field struct {
	Names []string
	Type  string
	Tag   string
	Line  int
}

// Struct is a struct type declaration.
type Struct struct {
	Name   string
	Fields []Field
	Line   int
}

// Registration is a model a call registers: its type, by its package qualifier when it names one
// (`repo_model.Repository`).
type Registration struct {
	Qualifier string
	Name      string
	ORM       ORM
	// Registry is whether the call is RegisterModel, which lists the application's models, rather than one that syncs
	// tables.
	Registry bool
	Line     int
}

// TableName is a TableName() method returning a string literal: the table and the method's line.
type TableName struct {
	Table string
	Line  int
}

// MapperCall is an xorm name mapper a call configures (`GonicMapper`, `SnakeMapper`, `SameMapper`), with what it names.
type MapperCall struct {
	Target MapperTarget
	Name   string
}

// File is one Go file's declarations.
type File struct {
	Path string
	// Directory is the repository-relative directory: its package's identity.
	Directory string
	// Imports are by the name the file uses: its alias, else the import path's last segment.
	Imports map[string]string
	Structs []Struct
	// TableNames are the TableName() methods returning a string literal, by receiver type.
	TableNames map[string]TableName
	// Registrations are the models of the calls made on the ORM, by the files stage's proof.
	Registrations []Registration
	// UnnamedRegistries are the lines of RegisterModel calls whose arguments name no model as new(T), &T{} or T{} (a
	// slice or a variable): the code still keeps its list of models. By the proof, as Registrations are.
	UnnamedRegistries []int
	// Mappers are the xorm name mappers it configures on an xorm engine or session, in order, by the proof.
	Mappers []MapperCall
	// SingularTables is whether it configures GORM's naming with a schema.NamingStrategy{SingularTable: true}.
	SingularTables bool

	// calls are the calls that may register models or set xorm's mappers, made on the ORM or not.
	calls []call
	// bindings are the names it binds, each in its scope: variables, parameters and receivers declared with a type
	// (`x *xorm.Engine`, `s *Store`), and names assigned (`db, err := gorm.Open(…)`, `sess := x.NewSession()`).
	bindings []binding
	// blocks are each block's enclosing block (packageScope for the package), by the block's index: where a name bound
	// in a block is seen, and which bindings hide which.
	blocks []int
	// functions and methods are the first result type of each function it declares, by name, and of each method, by
	// its receiver's type and its name.
	functions map[string]goType
	methods   map[[2]string]goType
	// fields are the type of each struct field it declares, by its struct and its name (an embedded field's is its
	// type's name).
	fields map[[2]string]goType
	// embeds are the ORM type each struct that embeds one embeds, by the struct's name: its methods are the struct's.
	embeds map[string]ORM
	// declaresRegistry is whether it declares a RegisterModel function, as a wrapper that keeps the list of xorm
	// models does.
	declaresRegistry bool
}

// call is a call that may register models or set xorm's mappers, as the reader finds it: the proof keeps it only when
// it's made on the ORM.
type call struct {
	// receiver is the expression it's called on, step by step: none for a plain function call (`RegisterModel(…)`);
	// unfollowed when the reader can't follow it (an index or a type assertion).
	receiver   []step
	unfollowed bool
	// name is the function or method called, and orm the ORM it belongs to.
	name string
	orm  ORM
	// models are the models a registration call names, and mappers the mappers a mapper call names.
	models  []Registration
	mappers []MapperCall
	// scope is the block it's in, and position its name's index in the file's tokens: where the names its receiver
	// may be are seen.
	scope    int
	position int
	line     int
}

// ListsModels is whether it calls RegisterModel, keeping a list of its models, whether or not the call names them.
func (f File) ListsModels() bool {
	if len(f.UnnamedRegistries) > 0 {
		return true
	}
	for _, registration := range f.Registrations {
		if registration.Registry {
			return true
		}
	}
	return false
}

// Declares is which registrations declare models. Code that keeps a list of its xorm models (RegisterModel) names
// them there, and syncs that list; an xorm Sync or Sync2 call naming a type directly is then a schema change (a
// migration syncing its snapshot of a table), not a model. Without such a list, every registration declares one;
// GORM's AutoMigrate, which no such list covers, always does.
func Declares(files []File) func(Registration) bool {
	listed := false
	for _, file := range files {
		listed = listed || file.ListsModels()
	}
	return func(registration Registration) bool {
		return registration.Registry || registration.ORM == Gorm || !listed
	}
}

// Read is what the Go source at path declares. Its Registrations, UnnamedRegistries and Mappers are left to the
// files stage, which keeps the calls made on the ORM, across the files read.
func Read(path, source string) File {
	tokens := tokenize(source)
	directory := ""
	if slash := strings.LastIndexByte(path, '/'); slash >= 0 {
		directory = path[:slash]
	}
	file := File{Path: path, Directory: directory, Imports: map[string]string{}, TableNames: map[string]TableName{},
		functions: map[string]goType{}, methods: map[[2]string]goType{}, fields: map[[2]string]goType{}, embeds: map[string]ORM{}}
	visited := newScopes()
	// groupEnd is the end of the `var (…)` group the tokens are in, whose lines each declare.
	groupEnd := 0
	// local are the structs declared inside a function, by their index in file.Structs, with the block each is in and
	// where.
	local := map[int]localType{}
	for index := 0; index < len(tokens); {
		current := tokens[index]
		visited.visit(tokens, index)
		scope := visited.current
		if current.isIdent("var") && followedBy(tokens, index, '(') {
			groupEnd = closing(tokens, index+1)
		}
		name := current.ident()
		switch {
		case name == "import":
			index = imports(tokens, index+1, file.Imports)
		case name == "type":
			first, declared := len(file.Structs), index
			index = types(tokens, index+1, &file.Structs)
			if scope != packageScope {
				for structIndex := first; structIndex < len(file.Structs); structIndex++ {
					local[structIndex] = localType{block: scope, position: declared}
				}
			}
		// An interface type's methods are declared, not called.
		case name == "interface" && followedBy(tokens, index, '{'):
			index = closing(tokens, index+1)
		case name == "func":
			if receiver, table, ok := tableName(tokens, index+1); ok {
				file.TableNames[receiver] = table
			}
			declaredFunction(tokens, index+1, scope, &file)
			index = declaredName(tokens, index+1)
		case name != "" && isCall(tokens, index):
			if found, ok := callAt(tokens, index, name, scope); ok {
				file.calls = append(file.calls, found)
			}
			index++
		case name != "":
			names(tokens, index, scope, index < groupEnd, &file)
			index++
		default:
			index++
		}
	}
	structFields(&file, local)
	file.blocks = visited.parents
	hideLocalTypes(&file, local)
	return file
}

// callAt is the call named at at, in scope, when it may register models or set xorm's mappers, with the expression
// it's called on.
func callAt(tokens []token, at int, name string, scope int) (call, bool) {
	found := call{name: name, scope: scope, position: at, line: tokens[at].line}
	if orm, ok := registrations[name]; ok {
		found.orm, found.models = orm, registered(tokens, at+2, orm, name == registry)
	} else if target, ok := mapperCalls[name]; ok {
		found.orm = Xorm
		for _, mapper := range mappers(tokens, at+2) {
			found.mappers = append(found.mappers, MapperCall{target, mapper})
		}
	} else {
		return call{}, false
	}
	receiver, followed := receiverOf(tokens, at)
	found.receiver, found.unfollowed = receiver, !followed
	return found, true
}

// followedBy is whether the token after index is the punctuation character.
func followedBy(tokens []token, index int, character rune) bool {
	next, ok := tokenAt(tokens, index+1)
	return ok && next.is(character)
}

// declaredName is the index after a function declaration's name, from the token after `func` at index (past a
// method's receiver), so the name declared (a RegisterModel wrapper's own) isn't read as a call; index itself for a
// function literal.
func declaredName(tokens []token, index int) int {
	name := index
	if first, ok := tokenAt(tokens, index); ok && first.is('(') {
		name = closing(tokens, index)
	}
	if declared, ok := tokenAt(tokens, name); ok && declared.ident() != "" && isCall(tokens, name) {
		return name + 1
	}
	return index
}

// isCall is whether the identifier at index is called: an opening parenthesis follows it.
func isCall(tokens []token, index int) bool {
	return followedBy(tokens, index, '(')
}

// isTrueField is whether the field at index is set to true in a composite literal.
func isTrueField(tokens []token, index int) bool {
	value, ok := tokenAt(tokens, index+2)
	return followedBy(tokens, index, ':') && ok && value.isIdent("true")
}

// closing is the index after the token closing the group that opens at index (`(`, `[` or `{`).
func closing(tokens []token, index int) int {
	depth := 0
	for at := index; at < len(tokens); at++ {
		switch {
		case tokens[at].opens():
			depth++
		case tokens[at].closes():
			depth = max(depth-1, 0)
			if depth == 0 {
				return at + 1
			}
		}
	}
	return len(tokens)
}

// span is tokens[from:to], empty when to doesn't reach past from.
func span(tokens []token, from, to int) []token {
	if to <= from || from >= len(tokens) {
		return nil
	}
	return tokens[from:min(to, len(tokens))]
}
