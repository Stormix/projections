package goorm

// The calls a Go file's declarations read: its imports, the TableName() methods that name tables, the models a
// registration call names, and the mappers a mapper call sets.

import (
	"strings"
)

// registered is the models a registration call's arguments (from index, after its `(`) name: new(T), &T{…} or T{…},
// each optionally pkg.T. A composite literal's body is skipped, so the literals nested in it aren't models.
func registered(tokens []token, index int, orm ORM, registry bool) []Registration {
	end := max(closing(tokens, index-1)-1, 0)
	var found []Registration
	for at := index; at < end; {
		current := tokens[at]
		var named *qualifiedName
		literal := false
		switch {
		case current.isIdent("new") && followedBy(tokens, at, '('):
			named = qualified(tokens, at+2)
		case current.is('&'):
			named, literal = qualified(tokens, at+1), true
		case current.ident() != "" && startsArgument(tokens, at, index):
			named, literal = qualified(tokens, at), true
		}
		if named != nil && literal {
			if next, ok := tokenAt(tokens, named.after); !ok || !next.is('{') {
				named = nil
			}
		}
		if named == nil {
			at++
			continue
		}
		found = append(found, Registration{Qualifier: named.qualifier, Name: named.name, ORM: orm, Registry: registry,
			Line: current.line})
		if literal {
			at = closing(tokens, named.after)
		} else {
			at = named.after
		}
	}
	return found
}

// startsArgument is whether the token at index starts one of a call's arguments (the first at first): right after
// `(` or `,`.
func startsArgument(tokens []token, index, first int) bool {
	for at := index - 1; at >= first; at-- {
		if tokens[at].kind != kindNewline {
			return tokens[at].is(',')
		}
	}
	return true
}

// qualifiedName is a type name, `T` or `pkg.T`: its qualifier ("" for none), its name and the index after it.
type qualifiedName struct {
	qualifier, name string
	after           int
}

// qualified is the type name at index, if there is one.
func qualified(tokens []token, index int) *qualifiedName {
	first, ok := tokenAt(tokens, index)
	if !ok || first.ident() == "" {
		return nil
	}
	if followedBy(tokens, index, '.') {
		name, ok := tokenAt(tokens, index+2)
		if !ok || name.ident() == "" {
			return nil
		}
		return &qualifiedName{first.text, name.text, index + 3}
	}
	return &qualifiedName{"", first.text, index + 1}
}

// mappers is the xorm mappers a mapper call's arguments (from index) name.
func mappers(tokens []token, index int) []string {
	var found []string
	for _, argument := range span(tokens, index, closing(tokens, index-1)-1) {
		if name := argument.ident(); strings.HasSuffix(name, "Mapper") {
			found = append(found, name)
		}
	}
	return found
}
