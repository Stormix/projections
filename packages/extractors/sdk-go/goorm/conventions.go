package goorm

// The built-in's conventions (inputs.conventions, docs/contracts/conventions.md): the shared database `naming`
// convention for the tables the ORM names, as GORM's NamingStrategy{TablePrefix} does, as data. A table a TableName()
// method names keeps its name. A naming function of the team's own is a [Rule] of its own, in Go.
//
// The convention builds a stage this library exports ([NamingTables]), so a team that outgrows it moves it into a
// custom extractor of its own without changing the extraction. [StageConventions], in the default composition, runs
// the definition's.

import (
	"fmt"
	"slices"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// StageTables is the name of the stage the naming.tables convention builds.
const StageTables = "go-orm-schema/conventions.naming.tables"

// The names of the conventions' shape: the input that holds them, the section the built-in reads and its rules'
// fields.
const (
	conventionsInput = "conventions"
	namingSection    = "naming"
	tablesRule       = "tables"
	columnsRule      = "columns"
	prefixField      = "prefix"
	suffixField      = "suffix"
	caseField        = "case"
	nameField        = "name"
)

// columnsUnread is why the built-in doesn't read a naming rule for columns.
const columnsUnread = "`go-orm-schema` applies `naming` to tables only: its columns are named by their tags or the ORM's own naming"

// invalidConventions is the summary of a definition whose conventions aren't valid: the built-in's own words, with
// the problems as the first error.
const invalidConventions = "inputs.conventions isn't valid: fix the convention the first error names"

// Problem is one thing wrong with a definition's conventions: where, as a JSON pointer into the definition, and what.
type Problem struct {
	Pointer string
	Message string
}

// Problems are everything wrong with a definition's conventions, in the order found.
type Problems []Problem

func (p *Problems) push(pointer, message string) {
	*p = append(*p, Problem{pointer, message})
}

// String is each problem on a line: its pointer, then what's wrong there.
func (p Problems) String() string {
	lines := make([]string, len(p))
	for i, problem := range p {
		lines[i] = problem.Pointer + ": " + problem.Message
	}
	return strings.Join(lines, "\n")
}

// Invalid is the failure the built-in reports for conventions with these problems, the definition's or those given to
// its stages by hand: a summary in its own words, the problems the first error.
func (p Problems) Invalid() error {
	return extractor.Fail(invalidConventions, &extractor.Diagnostic{Message: p.String()})
}

// pointer is pointer with key appended, escaped as RFC 6901 says.
func pointer(pointer, key string) string {
	return pointer + "/" + strings.ReplaceAll(strings.ReplaceAll(key, "~", "~0"), "/", "~1")
}

// conventionsRoot is where a definition's conventions are: /inputs/conventions.
func conventionsRoot() string {
	return pointer("/inputs", conventionsInput)
}

// tablesPointer is where the definition's table naming rule is.
func tablesPointer() string {
	return pointer(pointer(conventionsRoot(), namingSection), tablesRule)
}

// ReadConventions is the definition's table naming rule, read from its inputs and checked: nil without one, else every
// problem, each at its pointer into the definition.
func ReadConventions(inputs map[string]any) (Rule, Problems) {
	var problems Problems
	value, ok := inputs[conventionsInput]
	if !ok {
		return nil, nil
	}
	sections, ok := value.(map[string]any)
	if !ok {
		problems.push(conventionsRoot(), "Expected an object of conventions, each section by its name")
		return nil, problems
	}
	for _, name := range sortedKeys(sections) {
		if name != namingSection {
			problems.push(pointer(conventionsRoot(), name),
				fmt.Sprintf("`%s` has no `%s` convention; its conventions are `%s`", Extractor, name, namingSection))
		}
	}
	var rule Rule
	if section, ok := sections[namingSection]; ok {
		rule = readNaming(section, pointer(conventionsRoot(), namingSection), &problems)
	}
	if len(problems) > 0 {
		return nil, problems
	}
	return rule, nil
}

// CheckConventions is what's wrong with the definition's conventions, as it loads.
func CheckConventions(inputs map[string]any) Problems {
	_, problems := ReadConventions(inputs)
	return problems
}

func sortedKeys(object map[string]any) []string {
	keys := make([]string, 0, len(object))
	for key := range object {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	return keys
}

// only pushes a problem for each field object, at at, has beyond allowed.
func only(object map[string]any, allowed []string, at string, problems *Problems) {
	expected := make([]string, len(allowed))
	for i, name := range allowed {
		expected[i] = "`" + name + "`"
	}
	for _, key := range sortedKeys(object) {
		if !slices.Contains(allowed, key) {
			problems.push(pointer(at, key), fmt.Sprintf("Unknown field `%s`; expected %s", key, strings.Join(expected, ", ")))
		}
	}
}

// readNaming reads the naming section at at: a rule for tables, and why one for columns isn't read.
func readNaming(value any, at string, problems *Problems) Rule {
	sections, ok := value.(map[string]any)
	if !ok {
		problems.push(at, fmt.Sprintf("Expected an object with `%s`, `%s` or both", tablesRule, columnsRule))
		return nil
	}
	if _, ok := sections[columnsRule]; ok {
		problems.push(pointer(at, columnsRule), columnsUnread)
	}
	only(sections, []string{tablesRule, columnsRule}, at, problems)
	if tables, ok := sections[tablesRule]; ok {
		return readRule(tables, pointer(at, tablesRule), problems)
	}
	return nil
}

// readRule reads a naming rule at at: `prefix`, `suffix` and `case`. A `name` hook, which conventions no longer take,
// is a problem that says to use a stage instead.
func readRule(value any, at string, problems *Problems) Rule {
	fields, ok := value.(map[string]any)
	if !ok {
		problems.push(at, fmt.Sprintf("Expected an object with `%s`, `%s` and `%s`", prefixField, suffixField, caseField))
		return nil
	}
	_, hook := fields[nameField]
	if hook {
		problems.push(pointer(at, nameField), removedHook(nameField))
	}
	only(fields, []string{prefixField, suffixField, caseField, nameField}, at, problems)
	before := len(*problems)
	text := func(key string) string {
		value, ok := fields[key]
		if !ok {
			return ""
		}
		if text, ok := value.(string); ok && affix(text) {
			return text
		}
		problems.push(pointer(at, key), affixProblem())
		return ""
	}
	prefix, suffix := text(prefixField), text(suffixField)
	rule := DeclaredRule{Prefix: prefix, Suffix: suffix}
	if value, ok := fields[caseField]; ok {
		name, _ := value.(string)
		if rule.Case, ok = caseNamed(name); !ok {
			problems.push(pointer(at, caseField), "Expected `snake`, `camel` or `pascal`")
		}
	}
	if len(fields) == 0 {
		problems.push(at, fmt.Sprintf("Expected `%s`, `%s` and `%s`", prefixField, suffixField, caseField))
	}
	if len(*problems) != before || hook {
		return nil
	}
	return rule
}

// removedHook is what's wrong with a definition that still gives a CEL hook, key: hooks were removed, and a stage in
// the team's own extractor does what they did.
func removedHook(key string) string {
	return fmt.Sprintf("Conventions no longer take CEL hooks, so `%s` was removed: use a stage in your own extractor, in your own language, instead", key)
}
