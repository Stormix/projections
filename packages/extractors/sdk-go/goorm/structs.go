package goorm

// Struct type declarations: single and grouped type declarations, and each struct field's names, type and tag.

import (
	"fmt"
	"strings"
	"unicode"
)

// types reads a type declaration starting at index, single or grouped, keeping its struct types, and is the index
// after it.
func types(tokens []token, index int, structs *[]Struct) int {
	if first, ok := tokenAt(tokens, index); ok && first.is('(') {
		end := closing(tokens, index)
		for at := index + 1; at < end-1; {
			if tokens[at].ident() != "" {
				at = specType(tokens, at, structs)
			} else {
				at++
			}
		}
		return end
	}
	return specType(tokens, index, structs)
}

// specType reads one type spec at index (`Name struct { … }`), keeping a struct type, and is the index after it.
// Generic types are skipped.
func specType(tokens []token, index int, structs *[]Struct) int {
	name, ok := tokenAt(tokens, index)
	if !ok || name.ident() == "" {
		return index + 1
	}
	keyword, hasKeyword := tokenAt(tokens, index+1)
	if hasKeyword && keyword.isIdent("struct") && followedBy(tokens, index+1, '{') {
		end := closing(tokens, index+2)
		*structs = append(*structs, Struct{Name: name.text, Fields: fields(span(tokens, index+3, end-1)), Line: name.line})
		return end
	}
	// Any other type: to the end of its line, past any braces it opens.
	at := index + 1
	for at < len(tokens) && tokens[at].kind != kindNewline {
		if tokens[at].opens() {
			at = closing(tokens, at)
		} else {
			at++
		}
	}
	return at
}

// fields is the fields of a struct body: one declaration per line (or `;`), outside nested braces.
func fields(body []token) []Field {
	var found []Field
	start := 0
	for index := 0; index <= len(body); {
		switch {
		case index == len(body) || body[index].kind == kindNewline || body[index].is(';'):
			if declared, ok := field(span(body, start, index)); ok {
				found = append(found, declared)
			}
			start = index + 1
			index++
		case body[index].opens():
			index = closing(body, index)
		default:
			index++
		}
	}
	return found
}

// field is one field declaration: `A, B Type`, `Name Type`, or an embedded `Type`, `*Type` or `pkg.Type`, each with
// an optional tag.
func field(tokens []token) (Field, bool) {
	if len(tokens) == 0 {
		return Field{}, false
	}
	first := tokens[0]
	body, tag := tokens, ""
	if last := tokens[len(tokens)-1]; last.kind == kindStr && len(tokens) > 1 {
		body, tag = tokens[:len(tokens)-1], last.text
	}
	if first.is('*') || len(body) == 1 || (len(body) > 1 && body[1].is('.')) {
		return Field{Names: []string{}, Type: typeText(body), Tag: tag, Line: first.line}, true
	}
	names := []string{}
	index := 0
	for index < len(body) && body[index].ident() != "" {
		names = append(names, body[index].text)
		if followedBy(body, index, ',') {
			index += 2
		} else {
			index++
			break
		}
	}
	if index >= len(body) {
		return Field{}, false
	}
	return Field{Names: names, Type: typeText(body[index:]), Tag: tag, Line: first.line}, true
}

// typeText is a type as written, its tokens joined, with a space only between two words (`chan int`).
func typeText(tokens []token) string {
	var text strings.Builder
	previousWord := false
	for _, current := range tokens {
		var piece string
		word := false
		switch current.kind {
		case kindIdent, kindNumber:
			piece, word = current.text, true
		case kindPunct:
			piece = string(current.punct)
		case kindStr:
			piece = debugQuoted(current.text)
		case kindNewline:
			continue
		}
		if word && previousWord {
			text.WriteByte(' ')
		}
		text.WriteString(piece)
		previousWord = word
	}
	return text.String()
}

// debugQuoted is text quoted as the reader has always written a string literal within a type: between double quotes,
// with `\0`, `\t`, `\r`, `\n`, `\\` and `\"` escaped, and any character that doesn't print, or that extends the one
// before it, as `\u{hex}`.
func debugQuoted(text string) string {
	var quoted strings.Builder
	quoted.WriteByte('"')
	for _, c := range text {
		switch {
		case c == 0:
			quoted.WriteString(`\0`)
		case c == '\t':
			quoted.WriteString(`\t`)
		case c == '\r':
			quoted.WriteString(`\r`)
		case c == '\n':
			quoted.WriteString(`\n`)
		case c == '\\' || c == '"':
			quoted.WriteByte('\\')
			quoted.WriteRune(c)
		case unicode.In(c, unicode.Mn, unicode.Me) || !unicode.IsPrint(c):
			fmt.Fprintf(&quoted, `\u{%x}`, c)
		default:
			quoted.WriteRune(c)
		}
	}
	quoted.WriteByte('"')
	return quoted.String()
}
