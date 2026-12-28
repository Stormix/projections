package extractor

import (
	"reflect"
	"strings"
)

// How encoding/json names a struct's fields, which exact_typed.go reads a struct's JSON beside.

// fieldNamed is the index of the field encoding/json writes as name: the shallowest of that name, a tagged one before
// an untagged one at the same depth; nil for none, or for two it can't tell apart.
func fieldNamed(of reflect.Type, name string) []int {
	var found []int
	depth, tagged, ambiguous := -1, false, false
	for _, field := range reflect.VisibleFields(of) {
		tag := field.Tag.Get("json")
		if tag == "-" || (!field.IsExported() && !field.Anonymous) {
			continue
		}
		named, _, _ := strings.Cut(tag, ",")
		if field.Anonymous && named == "" && embedsStruct(field.Type) {
			continue
		}
		if named == "" {
			named = field.Name
		}
		if named != name {
			continue
		}
		switch {
		case depth < 0 || len(field.Index) < depth || (len(field.Index) == depth && tag != "" && !tagged):
			found, depth, tagged, ambiguous = field.Index, len(field.Index), tag != "", false
		case len(field.Index) == depth && (tag != "") == tagged:
			ambiguous = true
		}
	}
	if ambiguous {
		return nil
	}
	return found
}

// embedsStruct is whether an embedded field's type is a struct or a pointer to one, whose fields encoding/json writes
// as its own.
func embedsStruct(of reflect.Type) bool {
	if of.Kind() == reflect.Pointer {
		of = of.Elem()
	}
	return of.Kind() == reflect.Struct
}
