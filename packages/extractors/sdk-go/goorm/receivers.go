package goorm

// The expressions calls are made on, and the expressions names are assigned from: what the proof (proof.go) follows to
// decide whether a call is made on the ORM.

// step is one step of an expression: a name (a variable, package, field, function or method), and whether it is called
// (`NewSession()`).
type step struct {
	name   string
	called bool
}

// previous is the index of the token before at that isn't a line break, as a selector or call may span lines, and
// whether there is one.
func previous(tokens []token, at int) (int, bool) {
	for index := at - 1; index >= 0; index-- {
		if tokens[index].kind != kindNewline {
			return index, true
		}
	}
	return 0, false
}

// next is the index of the first token from at that isn't a line break.
func next(tokens []token, at int) int {
	for index := at; index < len(tokens); index++ {
		if tokens[index].kind != kindNewline {
			return index
		}
	}
	return len(tokens)
}

// opening is the index of the token opening the group that the token at at (`)`, `]` or `}`) closes.
func opening(tokens []token, at int) (int, bool) {
	depth := 0
	for index := at; index >= 0; index-- {
		switch {
		case tokens[index].closes():
			depth++
		case tokens[index].opens():
			depth = max(depth-1, 0)
			if depth == 0 {
				return index, true
			}
		}
	}
	return 0, false
}

// receiverOf is the expression the call named at at is made on, read back from its name: none for a plain function
// call (`RegisterModel(…)`), and false when a step isn't a name or a call of one (an index or a type assertion).
func receiverOf(tokens []token, at int) ([]step, bool) {
	steps := []step{}
	index := at
	for {
		dot, ok := previous(tokens, index)
		if !ok || !tokens[dot].is('.') {
			break
		}
		before, ok := previous(tokens, dot)
		if !ok {
			return nil, false
		}
		called := tokens[before].is(')')
		name := before
		if called {
			open, ok := opening(tokens, before)
			if !ok {
				return nil, false
			}
			if name, ok = previous(tokens, open); !ok {
				return nil, false
			}
		}
		if tokens[name].ident() == "" {
			return nil, false
		}
		steps = append(steps, step{tokens[name].ident(), called})
		index = name
	}
	for left, right := 0, len(steps)-1; left < right; left, right = left+1, right-1 {
		steps[left], steps[right] = steps[right], steps[left]
	}
	return steps, true
}

// chain is the expression from at, a name followed by selectors and calls (`gorm.Open(…)`, `x.NewSession()`), step by
// step, and the index after it; false when it starts otherwise.
func chain(tokens []token, at int) ([]step, int, bool) {
	var steps []step
	index := at
	for {
		current, ok := tokenAt(tokens, index)
		if !ok || current.ident() == "" {
			return nil, 0, false
		}
		called := followedBy(tokens, index, '(')
		after := index + 1
		if called {
			after = closing(tokens, index+1)
		}
		steps = append(steps, step{current.ident(), called})
		if dot, ok := tokenAt(tokens, after); !ok || !dot.is('.') {
			return steps, after, true
		}
		index = next(tokens, after+1)
	}
}
