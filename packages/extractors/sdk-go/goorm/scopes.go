package goorm

// Which block a file's tokens are in, as the reader visits them one by one: the package's, a function's (from its
// `func` keyword, so its receiver, parameters and results are its body's), a control statement's implicit block (from
// its `if`, `for`, `switch` or `select` keyword, holding its initializer's names) and its body's within it, a `case` or
// `default` clause's, or a block within one.

import "slices"

// packageScope is the package's block: the scope of what it declares outside every function.
const packageScope = -1

// The keywords whose statements are implicit blocks around their bodies, and those whose bodies hold clauses. An `if`
// statement's holds its `else` branches too.
var (
	statementKeywords = []string{"for", "switch", "select"}
	switchKeywords    = []string{"switch", "select"}
	// clauseKeywords start a clause of a `switch` or `select`.
	clauseKeywords = []string{"case", "default"}
)

const (
	ifKeyword   = "if"
	elseKeyword = "else"
)

// scopes are the blocks a file opens and the one the tokens visited are in.
type scopes struct {
	// parents is each block's enclosing block, by its index: packageScope for the package.
	parents []int
	open    []int
	// bodies are the blocks opened at a `func` keyword, by the index of the brace that opens their bodies, until it.
	bodies map[int]int
	// signatures are the blocks of function types' parameters and results (`func(db *Cache)`), which declare nothing
	// outside them, and the index each ends before.
	signatures map[int]int
	// statementBraces are the braces that open the bodies of `for`, `switch` and `select` statements whose implicit
	// blocks are open, and whether each is a `switch` or `select`; statementBodies those bodies' blocks, which end
	// their statements.
	statementBraces map[int]bool
	statementBodies map[int]bool
	// switches and clauses are the blocks of `switch` and `select` bodies, and of their clauses.
	switches map[int]bool
	clauses  map[int]bool
	// ifs are the implicit blocks of `if` statements, open until their last branch ends; branchBraces the braces that
	// open their branches' bodies, and branches those bodies' blocks.
	ifs          map[int]bool
	branchBraces map[int]bool
	branches     map[int]bool
	current      int
}

func newScopes() *scopes {
	return &scopes{
		bodies: map[int]int{}, signatures: map[int]int{}, statementBraces: map[int]bool{}, statementBodies: map[int]bool{},
		switches: map[int]bool{}, clauses: map[int]bool{}, ifs: map[int]bool{}, branchBraces: map[int]bool{},
		branches: map[int]bool{}, current: packageScope,
	}
}

// top is the block open innermost, and whether one is.
func (s *scopes) top() (int, bool) {
	if len(s.open) == 0 {
		return 0, false
	}
	return s.open[len(s.open)-1], true
}

// visit visits the token at at.
func (s *scopes) visit(tokens []token, at int) {
	for {
		top, ok := s.top()
		end, signature := s.signatures[top]
		if !ok || !signature || end > at {
			break
		}
		s.leave()
	}
	current := tokens[at]
	keyword := current.ident()
	switch {
	case current.is('{'):
		// A function's body: its block is open since its keyword.
		if _, ok := s.bodies[at]; ok {
			delete(s.bodies, at)
			return
		}
		block := s.block()
		if isSwitch, ok := s.statementBraces[at]; ok {
			delete(s.statementBraces, at)
			s.statementBodies[block] = true
			if isSwitch {
				s.switches[block] = true
			}
		}
		afterElse := at > 0 && tokens[at-1].isIdent(elseKeyword)
		if s.branchBraces[at] || afterElse {
			delete(s.branchBraces, at)
			s.branches[block] = true
		}
		s.enter(block)
	case current.is('}'):
		if top, ok := s.top(); ok && s.clauses[top] {
			s.leave()
		}
		ended, ok := s.leave()
		// A `for`, `switch` or `select` body ends its statement's implicit block.
		if ok && s.statementBodies[ended] {
			s.leave()
		}
		// A branch ends its `if` statement, and an `if` that is an `else` branch the one around it, unless an `else`
		// follows. Any other block (a composite literal in the header, say) ends nothing more.
		branch := ok && s.branches[ended]
		next, hasNext := tokenAt(tokens, at+1)
		continues := hasNext && next.isIdent(elseKeyword)
		for branch && !continues {
			top, open := s.top()
			if !open || !s.ifs[top] {
				break
			}
			s.leave()
		}
	case keyword == ifKeyword:
		if brace, ok := statementBody(tokens, at); ok {
			block := s.block()
			s.ifs[block] = true
			s.branchBraces[brace] = true
			s.enter(block)
		}
	// A function type, among them a function's result type (`func(db *gorm.DB) func() {`), has no body of its own.
	case keyword == "func":
		brace, ok := functionBody(tokens, at)
		if _, opened := s.bodies[brace]; ok && !opened {
			s.opens(brace)
		} else {
			s.signature(tokens, at)
		}
	case slices.Contains(statementKeywords, keyword):
		if brace, ok := statementBody(tokens, at); ok {
			block := s.block()
			s.statementBraces[brace] = slices.Contains(switchKeywords, keyword)
			s.enter(block)
		}
	case slices.Contains(clauseKeywords, keyword):
		s.clause()
	}
}

// opens opens a function's block now, for the body whose brace is at brace: a brace in the header before it
// (`interface{}` among its parameters) opens a block within it.
func (s *scopes) opens(brace int) {
	block := s.block()
	s.bodies[brace] = block
	s.enter(block)
}

// signature opens a block for the parameters and results of the function type whose `func` keyword is at at, until
// they end.
func (s *scopes) signature(tokens []token, at int) {
	if end, ok := signatureEnd(tokens, at); ok {
		block := s.block()
		s.signatures[block] = end
		s.enter(block)
	}
}

// clause starts a clause of the `switch` or `select` whose body is open, ending the one before it.
func (s *scopes) clause() {
	if top, ok := s.top(); ok && s.clauses[top] {
		s.leave()
	}
	if top, ok := s.top(); ok && s.switches[top] {
		block := s.block()
		s.clauses[block] = true
		s.enter(block)
	}
}

func (s *scopes) enter(block int) {
	s.open = append(s.open, block)
	s.current = block
}

// leave leaves the block open, returning it.
func (s *scopes) leave() (int, bool) {
	block, ok := s.top()
	if !ok {
		return 0, false
	}
	s.open = s.open[:len(s.open)-1]
	s.current = s.parents[block]
	return block, true
}

// block is a new block, within the one open.
func (s *scopes) block() int {
	parent := packageScope
	if top, ok := s.top(); ok {
		parent = top
	}
	s.parents = append(s.parents, parent)
	return len(s.parents) - 1
}
