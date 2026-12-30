package extractor

// The runner's scope globs as globset parses them (packages/cli/src/runtime/scope.rs), for scope_glob.go.

type globKind int

const (
	globLiteral globKind = iota
	globAny
	globZeroOrMore
	globRecursivePrefix
	globRecursiveSuffix
	globRecursiveZeroOrMore
	globClass
	globAlternates
)

// maxAlternatesDepth is the deepest that alternatives which write something may nest: the runner's matcher writes each
// as two nested levels of a regular expression, whose parser takes 250 at most, so it compiles none nested 125 deep.
const maxAlternatesDepth = 124

// globGroup is an open group of alternatives: the deepest group that writes something closed inside it, and whether
// anything does.
type globGroup struct {
	inner  int
	writes bool
}

type globToken struct {
	kind      globKind
	character rune
	negated   bool
	ranges    [][2]rune
	branches  [][]globToken
}

// globParser parses a glob as globset does; ok turns false for one it doesn't compile, which then matches nothing.
type globParser struct {
	characters        []rune
	index             int
	previous, current rune
	done              bool
	branches          [][]globToken
	alternates        []int
	groups            []globGroup
	ok                bool
}

// none is the rune bump and peek give past the glob's end; a glob's own runes are never it.
const none rune = -1

func (p *globParser) bump() rune {
	p.previous = p.current
	p.current = p.peek()
	p.index++
	return p.current
}

func (p *globParser) peek() rune {
	if p.index < len(p.characters) {
		return p.characters[p.index]
	}
	return none
}

func (p *globParser) push(token globToken) {
	p.branches[len(p.branches)-1] = append(p.branches[len(p.branches)-1], token)
}

func (p *globParser) pair() {
	p.push(globToken{kind: globZeroOrMore})
	p.push(globToken{kind: globZeroOrMore})
}

func (p *globParser) star() {
	before := p.previous
	if p.peek() != '*' {
		p.push(globToken{kind: globZeroOrMore})
		return
	}
	p.bump()
	if len(p.branches[len(p.branches)-1]) == 0 {
		if next := p.peek(); next != none && next != '/' {
			p.pair()
		} else {
			p.push(globToken{kind: globRecursivePrefix})
			p.bump()
		}
		return
	}
	if before != '/' && (len(p.branches) <= 1 || before != ',' && before != '{') {
		p.pair()
		return
	}
	var suffix bool
	switch next := p.peek(); {
	case next == none:
		p.bump()
		suffix = true
	case (next == ',' || next == '}') && len(p.branches) >= 2:
		suffix = true
	case next == '/':
		p.bump()
	default:
		p.pair()
		return
	}
	branch := p.branches[len(p.branches)-1]
	popped := branch[len(branch)-1]
	p.branches[len(p.branches)-1] = branch[:len(branch)-1]
	switch {
	case popped.kind == globRecursivePrefix || popped.kind == globRecursiveSuffix:
		p.push(popped)
	case suffix:
		p.push(globToken{kind: globRecursiveSuffix})
	default:
		p.push(globToken{kind: globRecursiveZeroOrMore})
	}
}

// closeGroup closes the innermost group: one whose branches write something nests a level deeper than its deepest, and
// past maxAlternatesDepth the runner's matcher doesn't compile the glob.
func (p *globParser) closeGroup() {
	group := p.groups[len(p.groups)-1]
	p.groups = p.groups[:len(p.groups)-1]
	if !group.writes {
		return
	}
	if group.inner >= maxAlternatesDepth {
		p.ok = false
		return
	}
	if len(p.groups) > 0 {
		parent := &p.groups[len(p.groups)-1]
		parent.inner = max(parent.inner, group.inner+1)
		parent.writes = true
	}
}

func (p *globParser) parse() []globToken {
	for character := p.bump(); p.ok && character != none; character = p.bump() {
		if len(p.groups) > 0 && character != '{' && character != '}' && character != ',' {
			p.groups[len(p.groups)-1].writes = true
		}
		switch {
		case character == '?':
			p.push(globToken{kind: globAny})
		case character == '*':
			p.star()
		case character == '[':
			p.class()
		case character == '{':
			p.alternates = append(p.alternates, len(p.branches))
			p.branches = append(p.branches, nil)
			p.groups = append(p.groups, globGroup{})
		case character == '}':
			if len(p.alternates) == 0 {
				p.ok = false
				break
			}
			p.closeGroup()
			start := p.alternates[len(p.alternates)-1]
			p.alternates = p.alternates[:len(p.alternates)-1]
			branches := append([][]globToken(nil), p.branches[start:]...)
			p.branches = p.branches[:start]
			p.push(globToken{kind: globAlternates, branches: branches})
		case character == ',' && len(p.alternates) > 0:
			p.branches = append(p.branches, nil)
		case character == '\\':
			escaped := p.bump()
			if escaped == none {
				p.ok = false
				break
			}
			p.push(globToken{kind: globLiteral, character: escaped})
		default:
			p.push(globToken{kind: globLiteral, character: character})
		}
	}
	if !p.ok || len(p.branches) > 1 {
		p.ok = false
		return nil
	}
	return p.branches[0]
}
