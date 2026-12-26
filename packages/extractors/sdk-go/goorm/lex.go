package goorm

// Go source as tokens: identifiers, string literals (a raw string's text as written, an interpreted one's without its
// quotes), punctuation, and the line breaks Go ends statements at. Comments are skipped.

import (
	"strconv"
	"strings"
	"unicode"
)

// kind is what a token is.
type kind int

const (
	kindIdent kind = iota
	// kindStr is a string literal's value: a raw string's text, or an interpreted string's text between its quotes.
	kindStr
	// kindNumber is a number or rune literal, as written.
	kindNumber
	kindPunct
	// kindNewline is the end of a line outside a comment or raw string.
	kindNewline
)

// token is one token and the line it starts on: its text for an identifier, string or number, its character for
// punctuation.
type token struct {
	kind  kind
	text  string
	punct rune
	line  int
}

// ident is the token's name when it is an identifier, else "".
func (t token) ident() string {
	if t.kind == kindIdent {
		return t.text
	}
	return ""
}

func (t token) is(character rune) bool {
	return t.kind == kindPunct && t.punct == character
}

func (t token) isIdent(name string) bool {
	return t.kind == kindIdent && t.text == name
}

// opens is whether the token opens a group: `(`, `[` or `{`.
func (t token) opens() bool {
	return t.is('(') || t.is('[') || t.is('{')
}

// closes is whether the token closes a group: `)`, `]` or `}`.
func (t token) closes() bool {
	return t.is(')') || t.is(']') || t.is('}')
}

// tokenAt is the token at index, and whether there is one.
func tokenAt(tokens []token, index int) (token, bool) {
	if index < 0 || index >= len(tokens) {
		return token{}, false
	}
	return tokens[index], true
}

// unquote is an interpreted Go string literal's value from the text between its quotes, its escapes decoded as
// strconv.Unquote decodes them: `\"`, `\\`, `\n` and the other single-letter escapes, `\xNN`, octal `\NNN`, `\uNNNN`
// and `\UNNNNNNNN`. An escape it can't read is kept as written.
func unquote(text string) string {
	chars := []rune(text)
	var value strings.Builder
	for index := 0; index < len(chars); {
		if chars[index] != '\\' || index+1 == len(chars) {
			value.WriteRune(chars[index])
			index++
			continue
		}
		decoded, ok, length := escape(chars[index+1:])
		if ok {
			value.WriteRune(decoded)
		} else {
			value.WriteString(string(chars[index:min(len(chars), index+1+length)]))
		}
		index += 1 + length
	}
	return value.String()
}

// escape is the character an escape (after its backslash) stands for, whether it reads one, and how far it reaches.
func escape(rest []rune) (rune, bool, int) {
	switch rest[0] {
	case 'n':
		return '\n', true, 1
	case 't':
		return '\t', true, 1
	case 'r':
		return '\r', true, 1
	case 'a':
		return '\a', true, 1
	case 'b':
		return '\b', true, 1
	case 'f':
		return '\f', true, 1
	case 'v':
		return '\v', true, 1
	case '\\', '"', '\'':
		return rest[0], true, 1
	case 'x':
		return hexEscape(rest, hexDigits)
	case 'u':
		return hexEscape(rest, shortUnicodeDigits)
	case 'U':
		return hexEscape(rest, longUnicodeDigits)
	}
	if octal(rest[0]) {
		digits := 0
		for digits < octalDigits && digits < len(rest) && octal(rest[digits]) {
			digits++
		}
		code, ok := radix(string(rest[:digits]), 8)
		return code, ok, digits
	}
	return 0, false, 1
}

// hexEscape is a `\x`, `\u` or `\U` escape of digits hexadecimal digits after its letter. How far it reaches counts
// the bytes of the text it read, not its characters, as the reader always has.
func hexEscape(rest []rune, digits int) (rune, bool, int) {
	text := string(rest[1:min(len(rest), 1+digits)])
	if len(text) != digits {
		return 0, false, 1 + len(text)
	}
	code, ok := radix(text, 16)
	return code, ok, 1 + len(text)
}

// radix is text read as a number in base (with an optional leading `+`), when it is a character.
func radix(text string, base int) (rune, bool) {
	if len(text) > 1 && text[0] == '+' {
		text = text[1:]
	}
	code, err := strconv.ParseUint(text, base, 32)
	if err != nil || code > unicode.MaxRune || (code >= surrogateFirst && code <= surrogateLast) {
		return 0, false
	}
	return rune(code), true
}

func octal(c rune) bool {
	return c >= '0' && c <= '7'
}

// alphabetic is whether c is a letter by Unicode's Alphabetic property: a letter, a letter number, or another
// alphabetic mark.
func alphabetic(c rune) bool {
	return unicode.IsLetter(c) || unicode.Is(unicode.Nl, c) || unicode.Is(unicode.Other_Alphabetic, c)
}

// alphanumeric is whether c is alphabetic or numeric (a decimal digit, a letter number or another numeric character).
func alphanumeric(c rune) bool {
	return alphabetic(c) || unicode.IsNumber(c)
}

// tokenize is the tokens of Go source.
func tokenize(source string) []token {
	chars := []rune(source)
	var tokens []token
	line := 1
	for index := 0; index < len(chars); {
		character := chars[index]
		start := line
		switch {
		case character == '\n':
			tokens = append(tokens, token{kind: kindNewline, line: line})
			line++
			index++
		case unicode.IsSpace(character):
			index++
		case character == '/' && index+1 < len(chars) && chars[index+1] == '/':
			for index < len(chars) && chars[index] != '\n' {
				index++
			}
		case character == '/' && index+1 < len(chars) && chars[index+1] == '*':
			index += 2
			for index < len(chars) && (chars[index] != '*' || index+1 >= len(chars) || chars[index+1] != '/') {
				if chars[index] == '\n' {
					line++
				}
				index++
			}
			index += 2
		case character == '`':
			end := index + 1
			for end < len(chars) && chars[end] != '`' {
				end++
			}
			text := string(chars[index+1 : end])
			line += strings.Count(text, "\n")
			tokens = append(tokens, token{kind: kindStr, text: text, line: start})
			index = end + 1
		case character == '"' || character == '\'':
			end := index + 1
			for end < len(chars) && chars[end] != character && chars[end] != '\n' {
				if chars[end] == '\\' {
					end += 2
				} else {
					end++
				}
			}
			end = min(end, len(chars))
			text := string(chars[index+1 : end])
			if character == '"' {
				tokens = append(tokens, token{kind: kindStr, text: unquote(text), line: start})
			} else {
				tokens = append(tokens, token{kind: kindNumber, text: text, line: start})
			}
			index = end + 1
		case alphabetic(character) || character == '_':
			end := index
			for end < len(chars) && (alphanumeric(chars[end]) || chars[end] == '_') {
				end++
			}
			tokens = append(tokens, token{kind: kindIdent, text: string(chars[index:end]), line: line})
			index = end
		case character >= '0' && character <= '9':
			end := index
			for end < len(chars) && (alphanumeric(chars[end]) || chars[end] == '.' || chars[end] == '_') {
				end++
			}
			tokens = append(tokens, token{kind: kindNumber, text: string(chars[index:end]), line: line})
			index = end
		default:
			tokens = append(tokens, token{kind: kindPunct, punct: character, line: line})
			index++
		}
	}
	return tokens
}
