package extractor

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
)

// Extraction is what an extractor writes: one aspect of the code at one revision. Its JSON always carries the
// protocol's version, which is why it has no field for it, and DefaultSchema when Schema is empty. Build one, then
// write it with [Result] or [Write], which check it and sort its items in the Engine's order.
type Extraction struct {
	// Schema is the domain schema, such as graph/v0 or architecture/v0; empty means DefaultSchema.
	Schema string
	// Entities are the extraction's entities, in any order.
	Entities []Entity
	// Relationships are the extraction's relationships, in any order.
	Relationships []Relationship
	// Vocabularies are typed conventions the extraction follows over its schema, such as dependency-injection/v0.
	Vocabularies []string
	// Volatile declares data that may vary between runs at the same revision, and how much.
	Volatile []Volatile
	// Presentation declares top-level data fields the extractor supplies in its ecosystem's own idiom for presentation,
	// beside the structured fields a comparison judges, so a difference in one is never a change.
	Presentation []Presentation
	// MissingInputs are declared inputs (files, folders or globs) the examined revision doesn't have.
	MissingInputs []string
	// Presence is whether the projection's subject exists at the revision; empty is unknown. [Request.Finish]
	// fills it in from the subject checks.
	Presence Presence
	// Metadata is data about the extraction as a whole.
	Metadata map[string]any
	// Warnings are what the extractor reported about the revision without failing ([Request.Warn]), written beside
	// the extraction; the runner takes them off before it reads it. [Request.Finish] fills them in.
	Warnings []Diagnostic
}

// LabelFormat is what a label, or a run of one, is.
type LabelFormat string

// The formats a label or a run may have.
const (
	// Code is an identifier, a path, a route or a package ID, set in the code font. A label that declares no format
	// is code.
	Code LabelFormat = "code"
	// Text is words people wrote, such as a display name, a task name or a schedule, set in the UI font.
	Text LabelFormat = "text"
)

// Parts joins runs of code and text into a label and its parts: empty runs are dropped and neighbours in one format
// joined. A label of one format comes back as that format with no parts, and an empty one as neither.
func Parts(runs ...LabelPart) (label string, format LabelFormat, parts []LabelPart) {
	for _, run := range runs {
		if run.Text == "" {
			continue
		}
		label += run.Text
		if last := len(parts) - 1; last >= 0 && parts[last].Format == run.Format {
			parts[last].Text += run.Text
		} else {
			parts = append(parts, run)
		}
	}
	if len(parts) == 1 {
		return label, parts[0].Format, nil
	}
	return label, "", parts
}

// Confidence is how an item is known.
type Confidence string

// The confidences an item may have.
const (
	// Authoritative is read from the source of truth, such as a compiler or a lockfile.
	Authoritative Confidence = "authoritative"
	// Derived is computed from authoritative facts.
	Derived Confidence = "derived"
	// Inferred is a heuristic guess, such as from naming conventions.
	Inferred Confidence = "inferred"
)

// document is an extraction's JSON, field for field, in the protocol's order.
type document struct {
	ProtocolVersion int            `json:"protocolVersion"`
	Schema          string         `json:"schema"`
	Entities        []Entity       `json:"entities"`
	Relationships   []Relationship `json:"relationships"`
	Vocabularies    []string       `json:"vocabularies,omitempty"`
	Volatile        []Volatile     `json:"volatile,omitempty"`
	Presentation    []Presentation `json:"presentation,omitempty"`
	MissingInputs   []string       `json:"missingInputs,omitempty"`
	Presence        Presence       `json:"presence,omitempty"`
	Metadata        map[string]any `json:"metadata,omitempty"`
	Warnings        []Diagnostic   `json:"warnings,omitempty"`
}

func (e Extraction) document() document {
	schema := e.Schema
	if schema == "" {
		schema = DefaultSchema
	}
	entities, relationships := e.Entities, e.Relationships
	if entities == nil {
		entities = []Entity{}
	}
	if relationships == nil {
		relationships = []Relationship{}
	}
	return document{ProtocolVersion, schema, entities, relationships, e.Vocabularies, e.Volatile, e.Presentation, e.MissingInputs,
		e.Presence, e.Metadata, e.Warnings}
}

// MarshalJSON writes the extraction as the protocol has it: protocolVersion and schema filled in, and entities and
// relationships as lists even when there are none. It neither checks nor sorts them; [Normalize] does.
func (e Extraction) MarshalJSON() ([]byte, error) {
	return marshal(e.document())
}

// UnmarshalJSON reads an extraction, ignoring its protocolVersion.
// Numbers in its data and metadata are json.Number, so an integer beyond float64's precision is kept as written.
func (e *Extraction) UnmarshalJSON(text []byte) error {
	var d document
	if err := decodeNumbers(text, &d); err != nil {
		return err
	}
	*e = Extraction{d.Schema, d.Entities, d.Relationships, d.Vocabularies, d.Volatile, d.Presentation, d.MissingInputs, d.Presence,
		d.Metadata, d.Warnings}
	return nil
}

// Normalize is the extraction Result writes, without writing it: Schema filled in and the items sorted by ID in the
// Engine's order (UTF-16 code units). It checks each item's basic shape (an ID, unique across entities and
// relationships; an entity's kind; a relationship's kind, from and to) and that Schema names a domain schema; the
// runner checks the rest. It doesn't change e.
func Normalize(e Extraction) (Extraction, error) {
	if e.Schema == "" {
		e.Schema = DefaultSchema
	}
	if !strings.Contains(e.Schema, "/") {
		return e, errors.New(say(messageSchemaNotDomain, "defaultSchema", quoted(DefaultSchema), "schema", quoted(e.Schema)))
	}
	e.Entities = slices.Clone(e.Entities)
	e.Relationships = slices.Clone(e.Relationships)
	for _, entity := range e.Entities {
		if entity.ID == "" {
			return e, errors.New(say(messageItemIdNotString, "item", "An entity", "id", quoted("")))
		}
		if entity.Kind == "" {
			return e, errors.New(say(messageItemNeedsField, "item", "entity", "id", quoted(entity.ID), "field", "kind"))
		}
	}
	for _, relationship := range e.Relationships {
		if relationship.ID == "" {
			return e, errors.New(say(messageItemIdNotString, "item", "A relationship", "id", quoted("")))
		}
		for _, field := range [...]struct{ name, value string }{{"kind", relationship.Kind}, {"from", relationship.From}, {"to", relationship.To}} {
			if field.value == "" {
				return e, errors.New(say(messageItemNeedsField, "item", "relationship", "id", quoted(relationship.ID), "field", field.name))
			}
		}
	}
	slices.SortStableFunc(e.Entities, func(a, b Entity) int { return CompareUTF16(a.ID, b.ID) })
	slices.SortStableFunc(e.Relationships, func(a, b Relationship) int { return CompareUTF16(a.ID, b.ID) })
	seen := map[string]string{}
	type named struct{ id, name string }
	var items []named
	for _, entity := range e.Entities {
		items = append(items, named{entity.ID, itemNamed(quoted(entity.Label), entity.Evidence)})
	}
	for _, relationship := range e.Relationships {
		name := quoted(relationship.Label)
		if relationship.Label == "" {
			name = quoted(relationship.From) + " \u2192 " + quoted(relationship.To)
		}
		items = append(items, named{relationship.ID, itemNamed(name, relationship.Evidence)})
	}
	for _, item := range items {
		if first, ok := seen[item.id]; ok {
			return e, errors.New(say(messageDuplicateId, "id", quoted(item.id), "first", first, "second", item.name))
		}
		seen[item.id] = item.name
	}
	return e, nil
}

// itemNamed is an item as a duplicate ID's message names it, as the Engine does: its name, and where its first
// evidence is.
func itemNamed(name string, evidence []Evidence) string {
	if len(evidence) == 0 {
		return name
	}
	first := evidence[0]
	if first.Location == nil {
		return fmt.Sprintf("%s (%s)", name, first.Source)
	}
	return fmt.Sprintf("%s (%s:%d)", name, first.Source, first.Location.Line)
}

// Write writes the normalized extraction to w as JSON, and returns it as written. It is the extraction's writer: in
// its items' Data and its Metadata, a number past JavaScript's safe-integer range (an integer of any width, a
// *big.Int, an integer-valued float, or a json.Number) is an exact number, {"exactNumber": "<text>"}, a real map that
// looks like one is escaped with ~ ("Exact numbers" in the extractions contract). A value JSON can't hold (a non-finite number, a channel) is an error naming its item.
func Write(w io.Writer, e Extraction) (Extraction, error) {
	normalized, err := Normalize(e)
	if err != nil {
		return normalized, err
	}
	normalized = written(normalized)
	for _, entity := range normalized.Entities {
		if _, err := marshal(entity); err != nil {
			return normalized, unrepresentable(quoted(entity.ID), err)
		}
	}
	for _, relationship := range normalized.Relationships {
		if _, err := marshal(relationship); err != nil {
			return normalized, unrepresentable(quoted(relationship.ID), err)
		}
	}
	text, err := normalized.MarshalJSON()
	if err != nil {
		return normalized, unrepresentable("", err)
	}
	if _, err := w.Write(text); err != nil {
		return normalized, fmt.Errorf("The extraction could not be written: %w", err)
	}
	return normalized, nil
}

func unrepresentable(item string, err error) error {
	holder := "The extraction"
	if item != "" {
		holder = "The item " + item
	}
	return fmt.Errorf("%s holds a value JSON can't represent (%w); use maps, slices, strings, finite numbers, "+
		"booleans and nil", holder, err)
}

var resultOnce sync.Mutex
var resultWritten bool

// decodeNumbers decodes text into v as encoding/json does, but numbers in untyped values as json.Number.
func decodeNumbers(text []byte, v any) error {
	decoder := json.NewDecoder(bytes.NewReader(text))
	decoder.UseNumber()
	return decoder.Decode(v)
}

// marshal is v as JSON without encoding/json's HTML escaping, as JavaScript writes it.
func marshal(v any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buffer.Bytes(), []byte("\n")), nil
}
