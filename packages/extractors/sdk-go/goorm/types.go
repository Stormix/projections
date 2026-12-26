package goorm

// Types as the source writes them: a declaration's, a struct field's, a composite literal's and a function's first
// result's.

import (
	"slices"
	"strings"
	"unicode"
)

// goType is a type as the source writes it: one of an ORM's types whose values register models or configure its naming
// (isORM), or any other named type, by its package's import path (path, "" for the file's own package) and its name.
type goType struct {
	isORM bool
	orm   ORM
	path  string
	name  string
}

// ormPackages are each ORM's package, by the import paths it's published under.
var ormPackages = map[string]ORM{
	"xorm.io/xorm":            Xorm,
	"github.com/go-xorm/xorm": Xorm,
	"gorm.io/gorm":            Gorm,
	"github.com/jinzhu/gorm":  Gorm,
}

// ormOfImport is the ORM whose package an import path names, and whether it names one.
func ormOfImport(path string) (ORM, bool) {
	orm, ok := ormPackages[path]
	return orm, ok
}

// ormTypes are the types of each ORM's package whose values register models or configure its naming: xorm's engines
// and sessions, GORM's DB and Migrator.
var ormTypes = map[string]ORM{
	"Engine":          Xorm,
	"EngineGroup":     Xorm,
	"Session":         Xorm,
	"Interface":       Xorm,
	"EngineInterface": Xorm,
	"DB":              Gorm,
	"Migrator":        Gorm,
}

// keywords are Go's keywords: never a declared name, and never a type's name.
var keywords = []string{
	"break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func", "go", "goto",
	"if", "import", "interface", "map", "package", "range", "return", "select", "struct", "switch", "type", "var",
}

// typeKeywords are the keywords that start a type.
var typeKeywords = []string{"chan", "func", "interface", "map", "struct"}

// result is the first result type of a function whose parameters end before at: `T`, `(T, error)`, or named results
// such as `(db *gorm.DB, err error)` and `(a, b T)`.
func result(tokens []token, at int, imports map[string]string) (goType, bool) {
	open, ok := tokenAt(tokens, at)
	if !ok {
		return goType{}, false
	}
	if !open.is('(') {
		return typeAt(tokens, at, imports)
	}
	end := max(closing(tokens, at)-1, 0)
	elements := [][]int{{}}
	for index := at + 1; index < end; {
		current := tokens[index]
		if current.is(',') {
			elements = append(elements, []int{})
		} else if current.kind != kindNewline {
			elements[len(elements)-1] = append(elements[len(elements)-1], index)
		}
		if current.opens() {
			index = closing(tokens, index)
		} else {
			index++
		}
	}
	// Results are all named or none are: named, the first type is the first element's past its name.
	named := func(element []int) bool {
		return len(element) > 1 && tokens[element[0]].ident() != "" && !tokens[element[1]].is('.')
	}
	if slices.ContainsFunc(elements, named) {
		for _, element := range elements {
			if len(element) > 1 {
				return typeAt(tokens, element[1], imports)
			}
		}
		return goType{}, false
	}
	if len(elements[0]) == 0 {
		return goType{}, false
	}
	return typeAt(tokens, elements[0][0], imports)
}

// startsType is whether a type starts at at, after a name it declares: a name (`T`, `pkg.T`), a pointer, a slice
// (`[]T`), or a channel, function, interface, map or struct type.
func startsType(tokens []token, at int) bool {
	current, ok := tokenAt(tokens, at)
	if !ok {
		return false
	}
	if name := current.ident(); name != "" {
		return !slices.Contains(keywords, name) || slices.Contains(typeKeywords, name)
	}
	following, hasNext := tokenAt(tokens, at+1)
	return (current.is('*') && hasNext && following.ident() != "") || (current.is('[') && hasNext && following.is(']'))
}

// typeAt is the type at at, `T`, `*T`, `pkg.T` or `*xorm.Engine`, by the import paths imports gives aliases; false for
// a slice, map, channel, function or anonymous struct, or an expression.
func typeAt(tokens []token, at int, imports map[string]string) (goType, bool) {
	if pointer, ok := tokenAt(tokens, at); !ok {
		return goType{}, false
	} else if pointer.is('*') {
		at++
	}
	first, ok := tokenAt(tokens, at)
	if !ok || first.ident() == "" || slices.Contains(keywords, first.ident()) {
		return goType{}, false
	}
	if !followedBy(tokens, at, '.') {
		return goType{name: first.ident()}, true
	}
	name, ok := tokenAt(tokens, at+2)
	path, imported := imports[first.ident()]
	if !ok || name.ident() == "" || !imported {
		return goType{}, false
	}
	return qualifiedType(path, name.ident())
}

// qualifiedType is the type name of the package imported as path: an ORM's own type, or false for another of its
// types.
func qualifiedType(path, name string) (goType, bool) {
	orm, isORM := ormOfImport(path)
	if !isORM {
		return goType{path: path, name: name}, true
	}
	if of, ok := ormTypes[name]; ok && of == orm {
		return goType{isORM: true, orm: orm}, true
	}
	return goType{}, false
}

// literalType is a composite literal's type from its steps: `T` or `pkg.T`.
func literalType(steps []step, imports map[string]string) (goType, bool) {
	switch len(steps) {
	case 1:
		return goType{name: steps[0].name}, true
	case 2:
		path, ok := imports[steps[0].name]
		if !ok {
			return goType{}, false
		}
		return qualifiedType(path, steps[1].name)
	default:
		return goType{}, false
	}
}

// fieldType is a struct field's type as written (`*gorm.DB`, `Store`, `*models.Store`): its type's name and the type.
func fieldType(written string, imports map[string]string) (string, goType, bool) {
	written = strings.TrimLeft(written, "*")
	for _, character := range written {
		alphanumeric := unicode.IsLetter(character) || unicode.Is(unicode.Other_Alphabetic, character) || unicode.IsNumber(character)
		if !alphanumeric && character != '_' && character != '.' {
			return "", goType{}, false
		}
	}
	alias, name, qualified := strings.Cut(written, ".")
	if !qualified {
		return written, goType{name: written}, true
	}
	path, ok := imports[alias]
	if !ok {
		return "", goType{}, false
	}
	declared, ok := qualifiedType(path, name)
	return name, declared, ok
}
