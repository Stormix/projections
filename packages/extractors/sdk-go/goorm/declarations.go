package goorm

// What a Go file declares beside its types: its imports, and the TableName() methods that name its tables.

import (
	"strings"
)

// imports reads an import declaration starting at index, single or grouped, into imports, and is the index after it.
func imports(tokens []token, index int, imports map[string]string) int {
	spec := func(at int) int {
		alias, aliased := "", false
		if first, ok := tokenAt(tokens, at); ok {
			if first.kind == kindIdent {
				alias, aliased = first.text, true
				at++
			} else if first.is('.') || first.is('_') {
				at++
			}
		}
		if path, ok := tokenAt(tokens, at); ok && path.kind == kindStr {
			name := alias
			if !aliased {
				name = path.text[strings.LastIndexByte(path.text, '/')+1:]
			}
			imports[name] = path.text
		}
		return at + 1
	}
	if first, ok := tokenAt(tokens, index); ok && first.is('(') {
		end := closing(tokens, index)
		for at := index + 1; at < end-1; {
			if tokens[at].kind == kindNewline || tokens[at].is(';') {
				at++
			} else {
				at = spec(at)
			}
		}
		return end
	}
	return spec(index)
}

// tableName is a TableName method from the token after `func` at index: `(r Receiver) TableName() string { return
// "table" }`, with or without the receiver's name or pointer. Its receiver type, its table and its line.
func tableName(tokens []token, index int) (string, TableName, bool) {
	if first, ok := tokenAt(tokens, index); !ok || !first.is('(') {
		return "", TableName{}, false
	}
	end := closing(tokens, index)
	receiver := ""
	parameters := span(tokens, index+1, end-1)
	for at := len(parameters) - 1; at >= 0 && receiver == ""; at-- {
		receiver = parameters[at].ident()
	}
	method, ok := tokenAt(tokens, end)
	if receiver == "" || !ok || !method.isIdent(tableNameMethod) {
		return "", TableName{}, false
	}
	open := -1
	for at := end; at < len(tokens); at++ {
		if tokens[at].is('{') {
			open = at
			break
		}
	}
	if open < 0 {
		return "", TableName{}, false
	}
	var statements []token
	for _, statement := range span(tokens, open+1, closing(tokens, open)-1) {
		if statement.kind != kindNewline {
			statements = append(statements, statement)
		}
	}
	if len(statements) == 2 && statements[0].isIdent("return") && statements[1].kind == kindStr {
		return receiver, TableName{statements[1].text, method.line}, true
	}
	return "", TableName{}, false
}
