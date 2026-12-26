package goorm

// Which of the calls the reader found are made on an ORM. A Sync, Sync2 or AutoMigrate call, or one that sets xorm's
// mappers, counts only when what it's called on is provably a value of that ORM's package, followed step by step from
// the name declared in the nearest block around the call, or its package: a name declared with one of the ORM's types
// (`x *xorm.Engine`) or assigned from an expression that is one (`gorm.Open(…)`, `x.NewSession()`), a field or method
// of the struct type a name is declared with (`s.db` for `s *Store`, whose `db` is a `*gorm.DB`), a struct that embeds
// one of the ORM's types, or a value or function a repository package declares (`database.DB`). A RegisterModel call
// counts only when the package it names (its own, or the one it's qualified by) declares that function and imports
// xorm, as a wrapper that keeps the list of xorm models does. A call on anything else (a plain function of another
// package such as `localproxycfg.Sync`, or a value whose type the source read doesn't declare) declares nothing.

import (
	"slices"
	"sort"
)

// valueKind is what an expression is, as far as an ORM goes.
type valueKind int

const (
	// valueUnknown is something not provably an ORM's, nor a struct the source declares.
	valueUnknown valueKind = iota
	// valueORM is a value of an ORM's types, or obtained from one.
	valueORM
	// valueORMPackage is an ORM's own package.
	valueORMPackage
	// valuePackage is another imported package, by its directory when it's the repository's (hasDirectory).
	valuePackage
	// valueStruct is a value of a named type: its package's directory and its name.
	valueStruct
)

// unknown is a value not provably an ORM's.
var unknown = value{}

// declaredPackage is what one package (a directory) declares, across its files.
type declaredPackage struct {
	// values are its package-level variables.
	values map[string]value
	// functions and methods are what its functions return, by name, and its methods, by receiver type and name.
	functions map[string]value
	methods   map[[2]string]value
	// fields are its struct fields, by struct and name.
	fields map[[2]string]value
	// embeds are the ORM type each struct that embeds one embeds.
	embeds map[string]ORM
	// orms are the ORMs its files import.
	orms             map[ORM]bool
	declaresRegistry bool
}

func newDeclaredPackage() *declaredPackage {
	return &declaredPackage{values: map[string]value{}, functions: map[string]value{}, methods: map[[2]string]value{},
		fields: map[[2]string]value{}, embeds: map[string]ORM{}, orms: map[ORM]bool{}}
}

// site is where an expression is: its block and its position in its file's tokens.
type site struct {
	scope    int
	position int
}

// localKey is a name declared in a block of a file, by the file's index, the block's and the name.
type localKey struct {
	file  int
	block int
	name  string
}

// localValue is a declaration's value, unfollowed when it can't be followed.
type localValue struct {
	value      value
	unfollowed bool
}

// packages are what the repository's packages declare, and each declaration of a name in a block, at the position it's
// declared: it hides the same name outside the block from there on.
type packages struct {
	packages    map[string]*declaredPackage
	locals      map[localKey]map[int]localValue
	modules     []Module
	directories []string
}

// prove keeps, in each file's Registrations, UnnamedRegistries and Mappers, what its calls made on an ORM name; modules
// resolve the imports of the repository's packages.
func prove(files []File, modules []Module) {
	found := packagesOf(files, modules)
	kept := make([][]bool, len(files))
	for index := range files {
		kept[index] = make([]bool, len(files[index].calls))
		for callIndex := range files[index].calls {
			kept[index][callIndex] = found.madeOnORM(index, &files[index], &files[index].calls[callIndex])
		}
	}
	for index := range files {
		file := &files[index]
		file.Registrations, file.UnnamedRegistries, file.Mappers = nil, nil, nil
		for callIndex, call := range file.calls {
			if !kept[index][callIndex] {
				continue
			}
			if call.name == registry && len(call.models) == 0 {
				file.UnnamedRegistries = append(file.UnnamedRegistries, call.line)
			}
			file.Registrations = append(file.Registrations, call.models...)
			file.Mappers = append(file.Mappers, call.mappers...)
		}
	}
}

func packagesOf(files []File, modules []Module) *packages {
	found := &packages{packages: map[string]*declaredPackage{}, locals: map[localKey]map[int]localValue{}, modules: modules}
	for _, file := range files {
		if !slices.Contains(found.directories, file.Directory) {
			found.directories = append(found.directories, file.Directory)
		}
	}
	sort.Strings(found.directories)
	anyORM := false
	for _, file := range files {
		declared := found.packageOf(file.Directory)
		for _, path := range file.Imports {
			if orm, ok := ormOfImport(path); ok {
				declared.orms[orm] = true
				anyORM = true
			}
		}
		declared.declaresRegistry = declared.declaresRegistry || file.declaresRegistry
	}
	// Code that imports no ORM has no value of one to follow.
	if !anyORM {
		return found
	}
	for index := range files {
		found.declare(index, &files[index])
	}
	found.assign(files)
	return found
}

// packageOf is what the package in directory declares, added when it's first asked for.
func (p *packages) packageOf(directory string) *declaredPackage {
	declared, ok := p.packages[directory]
	if !ok {
		declared = newDeclaredPackage()
		p.packages[directory] = declared
	}
	return declared
}

// declare adds what file declares with a type: its functions', methods' and struct fields' types, and its names.
func (p *packages) declare(index int, file *File) {
	declared := p.packageOf(file.Directory)
	for name, returned := range file.functions {
		declared.functions[name] = p.typed(returned, file)
	}
	for key, returned := range file.methods {
		declared.methods[key] = p.typed(returned, file)
	}
	for key, written := range file.fields {
		declared.fields[key] = p.typed(written, file)
	}
	for name, orm := range file.embeds {
		declared.embeds[name] = orm
	}
	for _, bound := range file.bindings {
		typed := bound.kind == boundTyped
		var known value
		if typed {
			known = p.typed(bound.declared, file)
		}
		switch {
		case bound.scope != packageScope:
			positions := p.localPositions(localKey{index, bound.scope, bound.name})
			if _, ok := positions[bound.position]; !ok {
				positions[bound.position] = localValue{value: known, unfollowed: !typed}
			}
		case typed:
			p.bind(index, file, bound, known)
		}
	}
}

// localPositions are the declarations of key's name in its block, by position.
func (p *packages) localPositions(key localKey) map[int]localValue {
	positions, ok := p.locals[key]
	if !ok {
		positions = map[int]localValue{}
		p.locals[key] = positions
	}
	return positions
}

// typed is what a value of the type declared, as file writes it, is.
func (p *packages) typed(declared goType, file *File) value {
	switch {
	case declared.isORM:
		return value{kind: valueORM, orm: declared.orm}
	case declared.path == "":
		return value{kind: valueStruct, directory: file.Directory, name: declared.name}
	default:
		directory, ok := packageDirectory(declared.path, p.modules, p.directories)
		if !ok {
			return unknown
		}
		return value{kind: valueStruct, directory: directory, name: declared.name}
	}
}

// bind binds bound's name in file (at index) to known: in its block from its position on, or in its package.
func (p *packages) bind(index int, file *File, bound binding, known value) {
	if bound.scope != packageScope {
		p.localPositions(localKey{index, bound.scope, bound.name})[bound.position] = localValue{value: known}
		return
	}
	declared := p.packageOf(file.Directory)
	if _, ok := declared.values[bound.name]; !ok {
		declared.values[bound.name] = known
	}
}

// isBound is whether bound's name already has a value where it's declared.
func (p *packages) isBound(index int, file *File, bound binding) bool {
	if bound.scope != packageScope {
		declaration, ok := p.locals[localKey{index, bound.scope, bound.name}][bound.position]
		return ok && !declaration.unfollowed
	}
	declared, ok := p.packages[file.Directory]
	if !ok {
		return false
	}
	_, ok = declared.values[bound.name]
	return ok
}

// assign binds the names declared from expressions whose values are known, each evaluated where it's declared, until
// no more are.
func (p *packages) assign(files []File) {
	type found struct {
		file  int
		bound binding
		value value
	}
	for {
		var assigned []found
		for index := range files {
			file := &files[index]
			for _, bound := range file.bindings {
				if bound.kind != boundAssigned || p.isBound(index, file, bound) {
					continue
				}
				known := p.value(index, file, site{bound.scope, bound.position}, bound.steps)
				if known != unknown {
					assigned = append(assigned, found{index, bound, known})
				}
			}
		}
		if len(assigned) == 0 {
			return
		}
		for _, each := range assigned {
			p.bind(each.file, &files[each.file], each.bound, each.value)
		}
	}
}
