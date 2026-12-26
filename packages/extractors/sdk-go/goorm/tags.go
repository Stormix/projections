package goorm

// A field's struct tag, as each ORM reads its own key: `xorm:"pk autoincr VARCHAR(255) NOT NULL UNIQUE(s)"`, or
// `gorm:"column:name;type:varchar(100);primaryKey;uniqueIndex:idx"`.

import (
	"strings"
	"unicode"
)

// IndexSpec is an index a field's tag puts its column in: a name when the tag names one (columns sharing a name are
// one index), and whether it is unique.
type IndexSpec struct {
	Name   string
	Unique bool
}

// Spec is what a field's tag says about its column. A nil pointer is a setting the tag doesn't make.
type Spec struct {
	// Skip is `-`: not stored.
	Skip bool
	// Embed is xorm's `extends`, GORM's `embedded`: an embedded struct whose fields are this table's.
	Embed bool
	// Prefix is GORM's `embeddedPrefix`.
	Prefix *string
	// Name is the column's name, when the tag sets it.
	Name *string
	// SQLType is the column's database type, when the tag sets it (`VARCHAR(255)`).
	SQLType       *string
	PrimaryKey    bool
	AutoIncrement bool
	// Nullable is false for `NOT NULL`, true for `NULL`.
	Nullable *bool
	Default  *string
	// Indexes are the indexes it is in.
	Indexes []IndexSpec
	// Role is what the ORM writes into it itself: `created`, `updated`, `deleted` or `version`; "" for none.
	Role string
	// ForeignKey, References and ManyToMany are GORM's `foreignKey`, `references` and `many2many`.
	ForeignKey *string
	References *string
	ManyToMany *string
	// Serializer is GORM's `serializer:name` (or `json`): the field's value is stored encoded in its one column.
	Serializer *string
}

// Typed is whether the tag gives the column its own data type (GORM's `type:` or a serializer): GORM then stores the
// field in that column, never reading it as an association.
func (s Spec) Typed() bool {
	return s.SQLType != nil || s.Serializer != nil
}

// TagValue is the value of key in a struct tag, as Go's reflect.StructTag.Get reads it: its quoted text, unquoted.
func TagValue(tag, key string) (string, bool) {
	rest := strings.TrimLeftFunc(tag, unicode.IsSpace)
	for rest != "" {
		colon := strings.IndexByte(rest, ':')
		if colon < 0 {
			return "", false
		}
		name := rest[:colon]
		quoted, ok := strings.CutPrefix(rest[colon+1:], `"`)
		if !ok {
			return "", false
		}
		end := 0
		for end < len(quoted) && quoted[end] != '"' {
			if quoted[end] == '\\' {
				end += 2
			} else {
				end++
			}
		}
		found := quoted[:min(end, len(quoted))]
		if name == key {
			return unquote(found), true
		}
		rest = ""
		if end+1 <= len(quoted) {
			rest = strings.TrimLeftFunc(quoted[end+1:], unicode.IsSpace)
		}
	}
	return "", false
}

// TagORM is the ORM a tag is written for: the first of gorm and xorm it has a key for.
func TagORM(tag string) (ORM, bool) {
	if _, ok := TagValue(tag, "gorm"); ok {
		return Gorm, true
	}
	if _, ok := TagValue(tag, "xorm"); ok {
		return Xorm, true
	}
	return 0, false
}

// TagSpec is what a field's struct tag ("" for none) declares to orm: its column name, type, keys, indexes and
// association settings.
func TagSpec(tag string, orm ORM) Spec {
	if tag == "" {
		return Spec{}
	}
	key := "xorm"
	if orm == Gorm {
		key = "gorm"
	}
	text, ok := TagValue(tag, key)
	switch {
	case !ok:
		return Spec{}
	case orm == Gorm:
		return gormSpec(text)
	default:
		return xormSpec(text)
	}
}

// some is a setting a tag makes.
func some[T any](value T) *T {
	return &value
}

// xormSpec reads xorm's words: a quoted `'name'`, keywords (case-insensitive), `NAME(argument)` forms, and anything
// else a SQL type.
func xormSpec(tag string) Spec {
	var spec Spec
	words := xormWords(tag)
	for index := 0; index < len(words); index++ {
		word := words[index]
		head, argument, hasArgument := strings.Cut(word, "(")
		head = asciiLower(head)
		if hasArgument {
			argument = strings.Trim(strings.TrimRight(argument, ")"), "'")
		}
		switch head {
		case "-":
			spec.Skip = true
		case "<-", "->":
		case "pk":
			spec.PrimaryKey = true
		case "autoincr":
			spec.AutoIncrement = true
		case "notnull":
			spec.Nullable = some(false)
		case "null":
			spec.Nullable = some(true)
		case "unique":
			spec.Indexes = append(spec.Indexes, IndexSpec{Name: argument, Unique: true})
		case "index":
			spec.Indexes = append(spec.Indexes, IndexSpec{Name: argument})
		case "default":
			spec.Default = nil
			if index+1 < len(words) {
				spec.Default = some(strings.Trim(words[index+1], "'"))
			}
			index++
		case "created", "updated", "deleted", "version":
			spec.Role = head
		case "extends":
			spec.Embed = true
		case "json", "comment", "cache", "nocache", "utc", "local", "unsigned":
		default:
			switch {
			case head == "not" && index+1 < len(words) && asciiLower(words[index+1]) == "null":
				spec.Nullable = some(false)
				index++
			case strings.HasPrefix(word, "'"):
				spec.Name = some(strings.Trim(word, "'"))
			case spec.SQLType == nil:
				spec.SQLType = some(word)
			default:
				spec.SQLType = some(*spec.SQLType + " " + word)
			}
		}
	}
	return spec
}

// xormWords is an xorm tag's words: split at spaces, outside parentheses and quotes.
func xormWords(tag string) []string {
	var words []string
	var current strings.Builder
	depth, quoted := 0, false
	for _, character := range tag {
		switch {
		case character == '\'':
			quoted = !quoted
		case character == '(' && !quoted:
			depth++
		case character == ')' && !quoted:
			depth = max(depth-1, 0)
		}
		if unicode.IsSpace(character) && depth == 0 && !quoted {
			if current.Len() > 0 {
				words = append(words, current.String())
				current.Reset()
			}
		} else {
			current.WriteRune(character)
		}
	}
	if current.Len() > 0 {
		words = append(words, current.String())
	}
	return words
}

// gormSpec reads GORM's settings: `;`-separated, each `key` or `key:value`, keys case-insensitive.
func gormSpec(tag string) Spec {
	var spec Spec
	for _, setting := range strings.Split(tag, ";") {
		setting = strings.TrimSpace(setting)
		if setting == "" {
			continue
		}
		key, raw, hasValue := strings.Cut(setting, ":")
		var value *string
		if raw = strings.TrimSpace(raw); hasValue && raw != "" {
			value = some(raw)
		}
		key = strings.TrimSpace(key)
		switch strings.NewReplacer("_", "", " ", "").Replace(asciiLower(key)) {
		case "-":
			spec.Skip = true
		case "column":
			spec.Name = value
		case "type":
			spec.SQLType = value
		case "primarykey":
			spec.PrimaryKey = true
		case "autoincrement":
			spec.AutoIncrement = value == nil || *value != "false"
		case "notnull":
			spec.Nullable = some(false)
		case "default":
			spec.Default = value
		case "unique":
			spec.Indexes = append(spec.Indexes, IndexSpec{Unique: true})
		case "index", "uniqueindex":
			name, options := "", ""
			if value != nil {
				name, options, _ = strings.Cut(*value, ",")
			}
			unique := asciiLower(key) == "uniqueindex"
			for _, option := range strings.Split(options, ",") {
				unique = unique || asciiLower(strings.TrimSpace(option)) == "unique"
			}
			spec.Indexes = append(spec.Indexes, IndexSpec{Name: name, Unique: unique})
		case "embedded":
			spec.Embed = true
		case "embeddedprefix":
			spec.Prefix = value
		case "autocreatetime":
			spec.Role = "created"
		case "autoupdatetime":
			spec.Role = "updated"
		case "foreignkey":
			spec.ForeignKey = value
		case "references":
			spec.References = value
		case "many2many":
			spec.ManyToMany = value
		case "serializer":
			spec.Serializer = value
		case "json":
			spec.Serializer = some("json")
			if value != nil {
				spec.Serializer = value
			}
		}
	}
	return spec
}

// asciiLower is text with its ASCII capitals in lower case, and every other character as it is.
func asciiLower(text string) string {
	return strings.Map(func(c rune) rune {
		if c >= 'A' && c <= 'Z' {
			return c + ('a' - 'A')
		}
		return c
	}, text)
}
