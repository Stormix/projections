package goorm

// Where a control statement's or a function's body opens, and where a function type's signature ends.

// statementBody is the index of the brace that opens the body of the control statement whose keyword is at at: the
// first outside parentheses, brackets and function literals, as Go requires a composite literal in a header to be
// parenthesized.
func statementBody(tokens []token, at int) (int, bool) {
	for index := at + 1; ; {
		current, ok := tokenAt(tokens, index)
		if !ok {
			return 0, false
		}
		switch {
		case current.is('{'):
			return index, true
		case current.is('}'):
			return 0, false
		case current.is('('):
			index = closing(tokens, index)
		case current.is('['):
			index = pastLiteral(tokens, closing(tokens, index))
		case current.isIdent("func"):
			body, ok := functionBody(tokens, index)
			if !ok {
				return 0, false
			}
			index = closing(tokens, body)
		default:
			index++
		}
	}
}

// pastLiteral is the index after a slice, array or map literal's element type and body (`*pkg.T{…}`) from at, past
// its brackets; at when no literal's body follows.
func pastLiteral(tokens []token, at int) int {
	index := at
	if current, ok := tokenAt(tokens, index); ok && current.is('*') {
		index++
	}
	for {
		current, ok := tokenAt(tokens, index)
		if !ok || current.ident() == "" {
			break
		}
		index++
		if next, ok := tokenAt(tokens, index); ok && next.is('.') {
			index++
		}
	}
	if brace, ok := tokenAt(tokens, index); index > at && ok && brace.is('{') {
		return closing(tokens, index)
	}
	return at
}

// functionBody is the index of the brace that opens the body of the function whose `func` keyword is at at, and
// whether it has one (a function type doesn't): past a receiver, a name (and type parameters), the parameters and the
// results.
func functionBody(tokens []token, at int) (int, bool) {
	index := at + 1
	current, ok := tokenAt(tokens, index)
	if !ok {
		return 0, false
	}
	if current.is('(') {
		index = closing(tokens, index)
	}
	name, ok := tokenAt(tokens, index)
	if !ok {
		return 0, false
	}
	if next, hasNext := tokenAt(tokens, index+1); name.ident() != "" && hasNext && (next.is('(') || next.is('[')) {
		index++
		if tokens[index].is('[') {
			index = closing(tokens, index)
		}
		if parameters, ok := tokenAt(tokens, index); !ok || !parameters.is('(') {
			return 0, false
		}
		index = closing(tokens, index)
	}
	if parameters, ok := tokenAt(tokens, index); !ok {
		return 0, false
	} else if parameters.is('(') {
		index = closing(tokens, index)
	}
	for {
		current, ok := tokenAt(tokens, index)
		if !ok {
			return 0, false
		}
		literalType := current.isIdent("struct") || current.isIdent("interface")
		switch {
		case current.is('{'):
			return index, true
		case current.isIdent("func"):
			end, ok := signatureEnd(tokens, index)
			if !ok {
				return 0, false
			}
			index = end
		case current.ident() != "" && literalType && followedBy(tokens, index, '{'):
			index = closing(tokens, index+1)
		// A directional channel's arrow (`<-chan T`, `chan<- T`) is part of its type.
		case current.ident() != "" || current.is('*') || current.is('.') || current.is(']') || current.is('<') || current.is('-'):
			index++
		case current.is('['):
			index = closing(tokens, index)
		default:
			return 0, false
		}
	}
}

// signatureEnd is the index after the parameters and results of the function type whose `func` keyword is at at.
func signatureEnd(tokens []token, at int) (int, bool) {
	if !followedBy(tokens, at, '(') {
		return 0, false
	}
	after := closing(tokens, at+1)
	if results, ok := tokenAt(tokens, after); ok && results.is('(') {
		return closing(tokens, after), true
	}
	return after, true
}
