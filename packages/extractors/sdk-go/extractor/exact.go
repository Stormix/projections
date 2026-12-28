package extractor

import (
	"encoding"
	"encoding/json"
	"math/big"
	"reflect"
	"strings"
)

// The writer for numbers past JavaScript's safe-integer range and the objects that look like the form it writes them
// in ("Exact numbers" and "Reserved forms" in the extractions contract), and the reader that reads them back.

// exactNumber is the reserved name of an exact number.
const exactNumber = "exactNumber"

// collides is whether a key is exactNumber after zero or more ~.
func collides(key string) bool {
	return strings.TrimLeft(key, "~") == exactNumber
}

// writer writes one extraction's free-form data, and records whether it escaped or wrote any.
type writer struct {
	changed bool
	// active holds the maps, slices and pointers on the path the walk is on, so a cycle ends it.
	active map[reference]bool
}

// reference is a map, a slice or a pointer the walk is in: what it points to, its type and, for a slice, its length.
type reference struct {
	pointer uintptr
	of      reflect.Type
	length  int
}

// referenceOf is the reference a non-nil map, slice or pointer is, or false for any other value.
func referenceOf(of reflect.Value) (reference, bool) {
	switch of.Kind() {
	case reflect.Map, reflect.Pointer:
		if of.IsNil() {
			return reference{}, false
		}
		return reference{of.Pointer(), of.Type(), 0}, true
	case reflect.Slice:
		if of.IsNil() || of.Len() == 0 {
			return reference{}, false
		}
		return reference{of.Pointer(), of.Type(), of.Len()}, true
	}
	return reference{}, false
}

// fields writes each value of fields, never fields itself: an item's data and the metadata aren't forms.
func (w *writer) fields(fields map[string]any) map[string]any {
	if fields == nil {
		return nil
	}
	written := make(map[string]any, len(fields))
	for key, value := range fields {
		written[key] = w.value(value)
	}
	return written
}

func (w *writer) exact(text string) any {
	w.changed = true
	return map[string]any{exactNumber: text}
}

func (w *writer) value(value any) any {
	switch number := value.(type) {
	case nil:
		return nil
	case heldNumber:
		return w.exact(string(number))
	case json.Number:
		if text := exactNumberText(number); text != "" {
			return w.exact(text)
		}
		return number
	case *big.Int:
		if number == nil {
			return nil
		}
		if text := exactInteger(number); text != "" {
			return w.exact(text)
		}
		return json.Number(number.String())
	case big.Int:
		return w.value(&number)
	}
	return w.reflected(reflect.ValueOf(value), value)
}

// reflected writes a value by its kind: numbers of every width, and maps, slices and arrays of any element type. A
// value encoding/json writes its own way (a marshaler, a struct, a map with other keys) is written as encoding/json
// writes it ([writer.marshaled]), each number still of its own type; anything else (a string, a bool) as it is.
func (w *writer) reflected(of reflect.Value, value any) any {
	if marshals(of.Type()) || of.Kind() == reflect.Struct {
		return w.marshaled(value)
	}
	if at, ok := referenceOf(of); ok {
		// A value that holds itself is left as it is, for encoding/json to report the cycle as it did before.
		if w.active[at] {
			return value
		}
		if w.active == nil {
			w.active = map[reference]bool{}
		}
		w.active[at] = true
		defer delete(w.active, at)
	}
	switch of.Kind() {
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		if text := exactInteger(big.NewInt(of.Int())); text != "" {
			return w.exact(text)
		}
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uintptr:
		if text := exactInteger(new(big.Int).SetUint64(of.Uint())); text != "" {
			return w.exact(text)
		}
	case reflect.Float32, reflect.Float64:
		if text := exactFloat(of.Float()); text != "" {
			return w.exact(text)
		}
	case reflect.Pointer, reflect.Interface:
		if of.IsNil() {
			return value
		}
		return w.value(of.Elem().Interface())
	case reflect.Map:
		if of.Type().Key().Kind() != reflect.String {
			return w.marshaled(value)
		}
		return w.object(of)
	case reflect.Slice, reflect.Array:
		if of.Kind() == reflect.Slice && (of.IsNil() || of.Type().Elem().Kind() == reflect.Uint8) {
			return value
		}
		// Items encoding/json writes its own way are written with their collection, whose items it can address, so a
		// marshaler only a pointer has (on an item or on a struct item's field) still writes them.
		if item := of.Type().Elem(); marshals(item) || item.Kind() == reflect.Struct || item.Kind() == reflect.Array {
			return w.marshaled(value)
		}
		items := make([]any, of.Len())
		for index := range items {
			items[index] = w.value(of.Index(index).Interface())
		}
		return items
	}
	return value
}

// marshals is whether encoding/json writes a type with its own method: a json.Marshaler or an
// encoding.TextMarshaler, on the type or on a pointer to it (json.RawMessage, time.Time, one only a pointer has).
func marshals(of reflect.Type) bool {
	for _, kind := range []reflect.Type{of, reflect.PointerTo(of)} {
		if kind.Implements(jsonMarshaler) || kind.Implements(textMarshaler) {
			return true
		}
	}
	return false
}

var (
	jsonMarshaler = reflect.TypeFor[json.Marshaler]()
	textMarshaler = reflect.TypeFor[encoding.TextMarshaler]()
)

// marshaled writes a value as encoding/json writes it, read back with every number its text, then walked beside the
// value itself ([writer.typed]), so a float stays a double whatever its text. One with nothing to write is kept as it
// is, so Write writes it as before, its error included.
func (w *writer) marshaled(value any) any {
	text, err := marshal(value)
	var generic any
	if err != nil || decodeNumbers(text, &generic) != nil {
		return value
	}
	inner := &writer{}
	walked := inner.typed(generic, reflect.ValueOf(value))
	if !inner.changed {
		return value
	}
	w.changed = true
	return walked
}

// object writes a map: a one-key map whose key is exactNumber after any ~ escaped with one more ~, whatever its
// value, and every value written.
func (w *writer) object(of reflect.Value) any {
	if of.IsNil() {
		return of.Interface()
	}
	written := make(map[string]any, of.Len())
	iterator := of.MapRange()
	for iterator.Next() {
		key := iterator.Key().String()
		if of.Len() == 1 && collides(key) {
			w.changed = true
			key = "~" + key
		}
		written[key] = w.value(iterator.Value().Interface())
	}
	return written
}

// written is e as the Engine holds it: in its items' data and its metadata, each one-key object whose key is
// exactNumber after any ~ escaped with one more ~, then each number past JavaScript's safe-integer range (an integer
// of any width, a *big.Int, an integer-valued float, or a json.Number by its grammar) as an exact number,
// {"exactNumber": "<text>"}. It doesn't change e.
func written(e Extraction) Extraction {
	w := &writer{}
	entities := make([]Entity, len(e.Entities))
	for index, entity := range e.Entities {
		entity.Data = w.fields(entity.Data)
		entities[index] = entity
	}
	relationships := make([]Relationship, len(e.Relationships))
	for index, relationship := range e.Relationships {
		relationship.Data = w.fields(relationship.Data)
		relationships[index] = relationship
	}
	e.Entities, e.Relationships, e.Metadata = entities, relationships, w.fields(e.Metadata)
	return e
}
