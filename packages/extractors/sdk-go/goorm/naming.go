package goorm

// How the ORMs name tables and columns from Go names, as their own code does: xorm's name mappers (names.SnakeMapper,
// its default, names.GonicMapper and names.SameMapper), and GORM's default NamingStrategy (snake case with common
// initialisms, tables pluralized unless SingularTable).

import (
	"strings"
	"unicode/utf8"
)

// Mapper is an xorm name mapper.
type Mapper int

const (
	// Snake is names.SnakeMapper, xorm's default: an underscore before every capital (`UserID` is `user_i_d`).
	Snake Mapper = iota
	// Gonic is names.GonicMapper: initialisms stay together (`UserID` is `user_id`, `HTTPServer` is `http_server`).
	Gonic
	// Same is names.SameMapper: the Go name as it is.
	Same
)

// MapperNamed is the mapper an xorm mapper type's name (`GonicMapper`) selects, and whether it is one this knows.
func MapperNamed(name string) (Mapper, bool) {
	switch name {
	case "SnakeMapper":
		return Snake, true
	case "GonicMapper", "LintGonicMapper":
		return Gonic, true
	case "SameMapper":
		return Same, true
	}
	return 0, false
}

// Map is the name the mapper gives the Go name name.
func (m Mapper) Map(name string) string {
	switch m {
	case Gonic:
		return gonic(name)
	case Same:
		return name
	}
	return snake(name)
}

func asciiUpper(c rune) bool {
	return c >= 'A' && c <= 'Z'
}

func asciiLowerRune(c rune) rune {
	if asciiUpper(c) {
		return c + ('a' - 'A')
	}
	return c
}

// snake is xorm's snakeCasedName: an underscore before each capital but the first, then lower case.
func snake(name string) string {
	var text strings.Builder
	for index, character := range []rune(name) {
		if asciiUpper(character) && index > 0 {
			text.WriteByte('_')
		}
		text.WriteRune(asciiLowerRune(character))
	}
	return text.String()
}

// gonic is xorm's gonicCasedName: an underscore where a word starts, keeping a run of capitals (an initialism)
// together.
func gonic(name string) string {
	var text []rune
	for index, character := range []rune(name) {
		if asciiUpper(character) && index > 0 && !(len(text) > 0 && asciiUpper(text[len(text)-1])) {
			text = append(text, '_')
		}
		if !asciiUpper(character) && index > 1 {
			length := len(text)
			if asciiUpper(text[length-1]) && asciiUpper(text[length-2]) {
				last := text[length-1]
				text[length-1] = '_'
				text = append(text, last)
			}
		}
		text = append(text, character)
	}
	return asciiLower(string(text))
}

// gormInitialisms are GORM's common initialisms, which its naming writes as one word (`ID` as `Id`), in the order it
// tries them.
var gormInitialisms = [...]string{
	"API", "ASCII", "CPU", "CSS", "DNS", "EOF", "GUID", "HTML", "HTTP", "HTTPS", "ID", "IP", "JSON", "LHS", "QPS", "RAM", "RHS", "RPC",
	"SLA", "SMTP", "SSH", "TLS", "TTL", "UID", "UI", "UUID", "URI", "URL", "UTF8", "VM", "XML", "XSRF", "XSS",
}

// GormName is GORM's toDBName: initialisms as words, then snake case. It reads the name byte by byte, as the reader
// always has, so a byte beyond ASCII becomes the character of that number.
func GormName(name string) string {
	value := []byte(initialisms(name))
	if len(value) == 0 {
		return ""
	}
	upper := func(b byte) bool { return b >= 'A' && b <= 'Z' }
	lower := func(b byte) rune { return asciiLowerRune(rune(b)) }
	last, rest := value[len(value)-1], value[:len(value)-1]
	var text strings.Builder
	lastCase, currentCase := false, upper(value[0])
	for index, b := range rest {
		next := value[index+1]
		nextCase, nextNumber := upper(next), next >= '0' && next <= '9'
		if currentCase {
			if !(lastCase && (nextCase || nextNumber)) && index > 0 && value[index-1] != '_' && next != '_' {
				text.WriteByte('_')
			}
			text.WriteRune(lower(b))
		} else {
			text.WriteRune(rune(b))
		}
		lastCase, currentCase = currentCase, nextCase
	}
	if currentCase {
		if !lastCase && len(value) > 1 {
			text.WriteByte('_')
		}
		text.WriteRune(lower(last))
	} else {
		text.WriteRune(rune(last))
	}
	return text.String()
}

// initialisms is name with each common initialism written as a word (`UserID` is `UserId`), left to right.
func initialisms(name string) string {
	var text strings.Builder
	rest := name
scan:
	for rest != "" {
		for _, initialism := range gormInitialisms {
			if after, ok := strings.CutPrefix(rest, initialism); ok {
				text.WriteString(initialism[:1])
				text.WriteString(asciiLower(initialism[1:]))
				rest = after
				continue scan
			}
		}
		character, size := utf8.DecodeRuneInString(rest)
		text.WriteRune(character)
		rest = rest[size:]
	}
	return text.String()
}

// uncountable are the words GORM's pluralizer (jinzhu/inflection) leaves as they are.
var uncountable = [...]string{
	"equipment", "information", "rice", "money", "species", "series", "fish", "sheep", "jeans", "police", "news", "metadata",
}

// irregular are its irregular plurals.
var irregular = [...][2]string{
	{"person", "people"}, {"man", "men"}, {"child", "children"}, {"sex", "sexes"}, {"move", "moves"}, {"mouse", "mice"}, {"ox", "oxen"},
}

// suffixes are its suffix rules, most specific first: a singular ending, and what replaces it.
var suffixes = [...][2]string{
	{"quiz", "quizzes"}, {"matrix", "matrices"}, {"vertex", "vertices"}, {"index", "indices"}, {"alias", "aliases"},
	{"status", "statuses"}, {"bus", "buses"}, {"sis", "ses"}, {"ch", "ches"}, {"sh", "shes"}, {"ss", "sses"}, {"x", "xes"},
	{"ium", "ia"}, {"tum", "ta"}, {"fe", "ves"}, {"lf", "lves"},
}

// Plural is the plural GORM names a table by: the last word of a snake-case name pluralized, as jinzhu/inflection's
// common rules do.
func Plural(name string) string {
	head, word := "", name
	if underscore := strings.LastIndexByte(name, '_'); underscore >= 0 {
		head, word = name[:underscore], name[underscore+1:]
	}
	joined := func(plural string) string {
		if head == "" {
			return plural
		}
		return head + "_" + plural
	}
	for _, uncounted := range uncountable {
		if word == uncounted {
			return joined(word)
		}
	}
	for _, pair := range irregular {
		if word == pair[0] {
			return joined(pair[1])
		}
	}
	for _, pair := range suffixes {
		if strings.HasSuffix(word, pair[0]) {
			return joined(word[:len(word)-len(pair[0])] + pair[1])
		}
	}
	characters := []rune(word)
	if strings.HasSuffix(word, "y") && len(characters) > 1 && !strings.ContainsRune("aeiou", characters[len(characters)-2]) {
		return joined(word[:len(word)-1] + "ies")
	}
	if strings.HasSuffix(word, "s") {
		return joined(word)
	}
	return joined(word + "s")
}
