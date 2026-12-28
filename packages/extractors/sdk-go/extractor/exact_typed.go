package extractor

import (
	"encoding/json"
	"reflect"
)

// The walk beside a value encoding/json wrote (exact.go's writer.marshaled), so each number in it keeps its type.

// typed writes generic, what encoding/json wrote of source, as [writer.value] does, except that a number whose source
// is a float is written as a double: encoding/json writes a float64 below 1e21 without an exponent (1e20 as
// 100000000000000000000), which its text alone would read as an integer. A part with no source (one a marshaler
// wrote, or a field encoding/json named its own way) is read by its text.
func (w *writer) typed(generic any, source reflect.Value) any {
	source = concrete(source)
	switch generic := generic.(type) {
	case json.Number:
		if source.IsValid() && (source.Kind() == reflect.Float32 || source.Kind() == reflect.Float64) {
			if text := exactFloat(source.Float()); text != "" {
				return w.exact(text)
			}
			return generic
		}
		return w.value(generic)
	case []any:
		items := make([]any, len(generic))
		for index, item := range generic {
			items[index] = w.typed(item, element(source, index))
		}
		return items
	case map[string]any:
		written := make(map[string]any, len(generic))
		for key, item := range generic {
			child := member(source, key)
			if len(generic) == 1 && collides(key) {
				w.changed = true
				key = "~" + key
			}
			written[key] = w.typed(item, child)
		}
		return written
	}
	return generic
}

// concrete is source past its pointers and interfaces, or no value for a nil one or one encoding/json writes with its
// own method, whose parts are its own.
func concrete(source reflect.Value) reflect.Value {
	for source.IsValid() {
		if marshals(source.Type()) {
			return reflect.Value{}
		}
		if source.Kind() != reflect.Pointer && source.Kind() != reflect.Interface {
			return source
		}
		if source.IsNil() {
			return reflect.Value{}
		}
		source = source.Elem()
	}
	return source
}

// element is a slice's or an array's item at index, or no value.
func element(source reflect.Value, index int) reflect.Value {
	if source.IsValid() && (source.Kind() == reflect.Slice || source.Kind() == reflect.Array) && index < source.Len() {
		return source.Index(index)
	}
	return reflect.Value{}
}

// member is the value encoding/json wrote as key: a string-keyed map's entry, or the struct field of that JSON name;
// no value for any other.
func member(source reflect.Value, key string) reflect.Value {
	if !source.IsValid() {
		return reflect.Value{}
	}
	switch source.Kind() {
	case reflect.Map:
		if source.Type().Key().Kind() != reflect.String || marshals(source.Type().Key()) {
			return reflect.Value{}
		}
		return source.MapIndex(reflect.ValueOf(key).Convert(source.Type().Key()))
	case reflect.Struct:
		if index := fieldNamed(source.Type(), key); index != nil {
			if field, err := source.FieldByIndexErr(index); err == nil {
				return field
			}
		}
	}
	return reflect.Value{}
}
