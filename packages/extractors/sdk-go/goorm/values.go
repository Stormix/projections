package goorm

// The names a file binds and the types it declares them with: variables, parameters and method receivers by the
// function (or the package) they are in, names assigned from an expression, struct fields and embedded types, and what
// functions and methods return. And whether GORM's naming strategy keeps table names singular.

import "slices"

// gormSchema is GORM's schema package, whose NamingStrategy configures its table names.
const gormSchema = "gorm.io/gorm/schema"

// namingStrategy and singularTable are GORM's naming strategy type, and its field that keeps table names singular.
const (
	namingStrategy = "NamingStrategy"
	singularTable  = "SingularTable"
)

// boundKind is what a name is bound to.
type boundKind int

const (
	// boundTyped is a declared type: `x *xorm.Engine`, `s *Store`, `x := &Store{…}`.
	boundTyped boundKind = iota
	// boundAssigned is the value of an expression: `db, err := gorm.Open(…)`, `sess := x.NewSession()`.
	boundAssigned
	// boundOpaque is a declaration whose type or value the reader can't follow (`c := new(Cache)`, `xs []int`): the
	// name still hides the same name outside its block.
	boundOpaque
)

// binding is a name bound in a scope (a block's index, or packageScope), to its type or the expression it's assigned,
// at the index, in the file's tokens, of the name declared: a name declared in a block is seen from there on.
type binding struct {
	scope    int
	name     string
	kind     boundKind
	declared goType
	steps    []step
	position int
}

// localType is a struct type a function declares: the block it's in, and where.
type localType struct {
	block    int
	position int
}

// names reads what the name at at, in scope (in a `var (…)` group when grouped), binds into file: names declared with
// a type or by assignment, or GORM's naming strategy with `SingularTable: true`.
func names(tokens []token, at, scope int, grouped bool, file *File) {
	if path, ok := file.Imports[tokens[at].ident()]; ok && path == gormSchema && singularNaming(tokens, at) {
		file.SingularTables = true
	}
	if declaredNames, declared, typed, ok := declaredType(tokens, at, file.Imports); ok {
		kind := boundOpaque
		if typed {
			kind = boundTyped
		}
		for _, name := range declaredNames {
			file.bindings = append(file.bindings, binding{scope: scope, name: name, kind: kind, declared: declared, position: at})
		}
	}
	assignedNames, values, ok := assignment(tokens, at, grouped)
	if !ok {
		return
	}
	several := len(assignedNames) > 1
	var bindings []binding
	for index, name := range assignedNames {
		bound := binding{scope: scope, name: name, kind: boundOpaque, position: at}
		if index < len(values) && values[index] != nil {
			value := values[index]
			if !value.literal {
				bound.kind, bound.steps = boundAssigned, value.steps
			} else if declared, ok := literalType(value.steps, file.Imports); ok {
				bound.kind, bound.declared = boundTyped, declared
			}
		}
		// A name of several already declared in the same block (`ready, db := refresh(db)`) is reused, not declared
		// again: it keeps its type.
		reused := several && slices.ContainsFunc(file.bindings, func(earlier binding) bool {
			return earlier.scope == scope && earlier.name == name
		})
		if !reused {
			bindings = append(bindings, bound)
		}
	}
	file.bindings = append(file.bindings, bindings...)
}

// singularNaming is whether GORM's schema package, named at at, starts a NamingStrategy literal that sets
// `SingularTable: true`.
func singularNaming(tokens []token, at int) bool {
	strategy, ok := tokenAt(tokens, at+2)
	literal := followedBy(tokens, at, '.') && ok && strategy.isIdent(namingStrategy) && followedBy(tokens, at+2, '{')
	if !literal {
		return false
	}
	// The literal's own fields: a nested literal or call's (`prefix(Options{SingularTable: true})`) are another's.
	end := closing(tokens, at+3)
	for index := at + 4; index < end; {
		if tokens[index].isIdent(singularTable) && isTrueField(tokens, index) {
			return true
		}
		if tokens[index].opens() {
			index = closing(tokens, index)
		} else {
			index++
		}
	}
	return false
}

// startsList is whether the token may come before the first name of a list declared with one type
// (`a, b *xorm.Engine`).
func startsList(current token) bool {
	return current.kind == kindNewline || current.is('(') || current.is(',') || current.is('{') || current.is(';') ||
		current.isIdent("var")
}

// declaredType is the names the name at at starts or ends declaring with a type, and the type when the reader can
// follow it (typed): `x *xorm.Engine`, `a, b *Store`, `xs []int`.
func declaredType(tokens []token, at int, imports map[string]string) (names []string, declared goType, typed, ok bool) {
	name := tokens[at].ident()
	if name == "" || slices.Contains(keywords, name) || !startsType(tokens, at+1) {
		return nil, goType{}, false, false
	}
	if before, ok := previous(tokens, at); ok && tokens[before].is('.') {
		return nil, goType{}, false, false
	}
	declared, typed = typeAt(tokens, at+1, imports)
	names = []string{name}
	// A line may break after a comma (`a,\n b *gorm.DB`).
	for index := at; ; {
		comma, ok := previous(tokens, index)
		if !ok || !tokens[comma].is(',') || comma < 2 || !startsList(tokens[comma-2]) {
			break
		}
		earlier := tokens[comma-1].ident()
		if earlier == "" {
			break
		}
		names = append(names, earlier)
		index = comma - 1
	}
	return names, declared, typed, true
}
