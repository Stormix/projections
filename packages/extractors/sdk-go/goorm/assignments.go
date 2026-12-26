package goorm

// The names an assignment or a short variable declaration declares, and what each is assigned.

// assigned is what a name is assigned: an expression's steps, or a composite literal's type (`&Store{…}`,
// `models.Store{}`) when literal.
type assigned struct {
	steps   []step
	literal bool
}

// assignment is a declaration of the names from at by assignment, `x := …`, `x, err := …`, `a, b := x, y`,
// `var x = …`, or `x = …` beginning a line of a `var (…)` group (when grouped): the names, and what each is assigned,
// by position (an expression's steps or a composite literal's type, `&Store{…}`; nil when it's neither). One
// expression for several names (`x, err := f()`) is the first's. Not an assignment to a name declared before
// (`x = …`), a field (`s.db = …`), nor a later name of a list.
func assignment(tokens []token, at int, grouped bool) ([]string, []*assigned, bool) {
	before, hasBefore := previous(tokens, at)
	if hasBefore && (tokens[before].is('.') || tokens[before].is(',')) {
		return nil, nil, false
	}
	first, ok := tokenAt(tokens, at)
	if !ok || first.ident() == "" {
		return nil, nil, false
	}
	names := []string{first.ident()}
	index := at + 1
	for {
		comma, ok := tokenAt(tokens, index)
		if !ok || !comma.is(',') {
			break
		}
		name := next(tokens, index+1)
		declared, ok := tokenAt(tokens, name)
		if !ok || declared.ident() == "" {
			return nil, nil, false
		}
		names = append(names, declared.ident())
		index = name + 1
	}
	colon, ok := tokenAt(tokens, index)
	short := ok && colon.is(':')
	startsSpec := func(before int) bool {
		return tokens[before].isIdent("var") ||
			(grouped && (tokens[before].is('(') || tokens[at-1].kind == kindNewline || tokens[before].is(';')))
	}
	declared := short || (hasBefore && startsSpec(before))
	if short {
		index++
	}
	equals, ok := tokenAt(tokens, index)
	assigns := ok && equals.is('=') && !followedBy(tokens, index, '=')
	if !declared || !assigns {
		return nil, nil, false
	}
	var values []*assigned
	start := index + 1
	for {
		at := next(tokens, start)
		value, end, followed := assignedAt(tokens, at)
		values = append(values, value)
		// Each expression ends at a comma before the next, or at its statement's end, which ends the list.
		comma, hasComma := 0, false
		if followed {
			if separator, ok := tokenAt(tokens, end); ok && separator.is(',') {
				comma, hasComma = end, true
			}
		} else {
			comma, hasComma = nextComma(tokens, at)
		}
		if !hasComma || len(values) >= len(names) {
			break
		}
		start = comma + 1
	}
	return names, values, true
}

// assignedAt is what the expression from at assigns and the index after it, when the reader can follow the whole
// expression (followed).
func assignedAt(tokens []token, at int) (value *assigned, end int, followed bool) {
	start := at
	if ampersand, ok := tokenAt(tokens, at); ok && ampersand.is('&') {
		start = at + 1
	}
	steps, after, ok := chain(tokens, start)
	if !ok {
		return nil, 0, false
	}
	literal := followedBy(tokens, after-1, '{') && len(steps) <= 2 && !anyCalled(steps)
	value, end = &assigned{steps: steps, literal: literal}, after
	if literal {
		end = closing(tokens, after)
	}
	if !endsExpression(tokens, end) {
		return nil, 0, false
	}
	return value, end, true
}

func anyCalled(steps []step) bool {
	for _, step := range steps {
		if step.called {
			return true
		}
	}
	return false
}

// endsExpression is whether an expression may end before the token at at: at a comma, or the end of its statement or
// of the group it's in.
func endsExpression(tokens []token, at int) bool {
	current, ok := tokenAt(tokens, at)
	return !ok || current.kind == kindNewline || current.is(',') || current.is(';') || current.is(')') || current.is('}')
}

// nextComma is the index of the comma that ends the expression from at, outside its brackets; false when its
// statement ends first.
func nextComma(tokens []token, at int) (int, bool) {
	for index := at; index < len(tokens); {
		current := tokens[index]
		switch {
		case current.is(','):
			return index, true
		case current.kind == kindNewline || current.is(';') || current.is(')') || current.is('}'):
			return 0, false
		case current.opens():
			index = closing(tokens, index)
		default:
			index++
		}
	}
	return 0, false
}
