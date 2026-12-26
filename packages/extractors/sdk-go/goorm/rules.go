package goorm

// Naming rules: the case a rule puts a name in, a rule as data, and the stages a rule builds.

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Case is a case a naming rule puts a name in.
type Case int

const (
	// KeepCase leaves the ORM's name in its own case.
	KeepCase Case = iota
	// SnakeCase is `order_line`.
	SnakeCase
	// CamelCase is `orderLine`.
	CamelCase
	// PascalCase is `OrderLine`.
	PascalCase
)

// caseNamed is the case a rule's `case` names, and whether it is one.
func caseNamed(name string) (Case, bool) {
	switch name {
	case "snake":
		return SnakeCase, true
	case "camel":
		return CamelCase, true
	case "pascal":
		return PascalCase, true
	}
	return KeepCase, false
}

// Apply is name in this case. Words are split at `_`, `-`, spaces and case changes, and a run of capitals is one word
// (`HTTPServer` is `http` and `server`); digits stay with the word before them.
func (c Case) Apply(name string) string {
	if c == KeepCase {
		return name
	}
	var text strings.Builder
	for i, word := range caseWords(name) {
		switch {
		case c == SnakeCase:
			if i > 0 {
				text.WriteByte('_')
			}
			text.WriteString(word)
		case c == CamelCase && i == 0:
			text.WriteString(word)
		default:
			text.WriteString(capitalized(word))
		}
	}
	return text.String()
}

func capitalized(word string) string {
	first, size := utf8.DecodeRuneInString(word)
	if size == 0 {
		return ""
	}
	return upper(first) + word[size:]
}

func lowercase(c rune) bool {
	return unicode.IsLower(c) || unicode.Is(unicode.Other_Lowercase, c)
}

func uppercase(c rune) bool {
	return unicode.IsUpper(c) || unicode.Is(unicode.Other_Uppercase, c)
}

// caseWords are name's words, lowercase.
func caseWords(name string) []string {
	chars := []rune(name)
	var words []string
	var word strings.Builder
	for index, c := range chars {
		if c == '_' || c == '-' || c == ' ' {
			if word.Len() > 0 {
				words = append(words, word.String())
				word.Reset()
			}
			continue
		}
		lowerBefore := index > 0 && (lowercase(chars[index-1]) || unicode.IsNumber(chars[index-1]))
		acronymEnds := index > 0 && uppercase(chars[index-1]) && index+1 < len(chars) && lowercase(chars[index+1])
		if uppercase(c) && word.Len() > 0 && (lowerBefore || acronymEnds) {
			words = append(words, word.String())
			word.Reset()
		}
		word.WriteString(lower(c))
	}
	if word.Len() > 0 {
		words = append(words, word.String())
	}
	return words
}

// Rule is how a table the ORM names is named.
type Rule interface {
	// Check is what's wrong with the rule, each problem at a pointer below at, the rule's own; none when it is one a
	// definition could give.
	Check(at string) Problems
	// Apply is the name of what is logical in code (the Go type's name) and name by the ORM's default.
	Apply(logical, name string) string
}

// DeclaredRule is a naming rule as data: the ORM's name, in Case, between Prefix and Suffix.
type DeclaredRule struct {
	Prefix string
	Suffix string
	Case   Case
}

// Check is a prefix or suffix of more than 128 characters.
func (r DeclaredRule) Check(at string) Problems {
	var problems Problems
	for _, field := range []struct{ key, text string }{{prefixField, r.Prefix}, {suffixField, r.Suffix}} {
		if !affix(field.text) {
			problems.push(pointer(at, field.key), affixProblem())
		}
	}
	return problems
}

// Apply is name, in the rule's case, between its prefix and suffix.
func (r DeclaredRule) Apply(_, name string) string {
	return r.Prefix + r.Case.Apply(name) + r.Suffix
}

// affix is whether text can be a rule's prefix or suffix: at most 128 characters.
func affix(text string) bool {
	return utf8.RuneCountInString(text) <= maxNameLength
}

// affixProblem is what's wrong with a prefix or suffix that isn't one.
func affixProblem() string {
	return fmt.Sprintf("Expected text of at most %d characters", maxNameLength)
}

// NamingTables is the stage the naming.tables convention builds: every table the ORM names is named by rule, given
// the model's Go type name and the ORM's name for it. A table its TableName() names keeps its name.
func NamingTables(rule Rule) Stage {
	return Stage{Name: StageTables, Run: func(database *Database) error { return applyRule(rule, database) }}
}

// TablePrefix is the stage of a table naming convention as data: the ORM's name, in c, between prefix and suffix.
// GORM's NamingStrategy{TablePrefix: "shop_"} is TablePrefix("shop_", "", KeepCase).
func TablePrefix(prefix, suffix string, c Case) Stage {
	return NamingTables(DeclaredRule{Prefix: prefix, Suffix: suffix, Case: c})
}

// applyRule applies rule, checked first as the definition's is.
func applyRule(rule Rule, database *Database) error {
	if problems := rule.Check(tablesPointer()); len(problems) > 0 {
		return problems.Invalid()
	}
	for i := range database.Models {
		model := &database.Models[i]
		if model.Named {
			continue
		}
		model.Table = rule.Apply(model.Key.Name, model.Table)
	}
	return nil
}
