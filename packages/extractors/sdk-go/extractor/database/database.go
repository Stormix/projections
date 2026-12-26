// Package database builds database/v0 extractions: tables, columns and constraints joined by `contains`,
// `constrains`, `references`, `foreign-key` and `many-to-many` relationships, the graph the built-in schema extractors
// write. It is the Rust SDK's `database` module, for Go.
//
// An [Emitter] collects the items and owns how they join: a constraint is contained by its table and constrains each
// of its columns the table has, and a foreign key references its target table and links each of its columns to the
// one it references, when both tables have them. An adapter resolves what it reads (which table a model maps, which
// columns a key names, what a constraint is called) and passes resolved IDs, evidence and confidence; the emitter
// never names or resolves anything itself.
package database

import (
	"fmt"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// The constraint types the emitter writes itself.
const (
	// PrimaryKey is a constraint's type for a primary key.
	PrimaryKey = "primary-key"
	// ForeignKeyType is a constraint's type for a foreign key, and the kind of the link from each of its columns.
	ForeignKeyType = "foreign-key"
)

// unreserved are the bytes an ID part keeps as they are: ASCII letters and digits, and these.
const unreserved = "-_.!~*'()"

// percent is value with every byte but an unreserved one written as `%XX`, as every SDK writes an ID's parts.
func percent(value string) string {
	var result strings.Builder
	for _, b := range []byte(value) {
		if (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || strings.IndexByte(unreserved, b) >= 0 {
			result.WriteByte(b)
		} else {
			fmt.Fprintf(&result, "%%%02X", b)
		}
	}
	return result.String()
}

// ItemID is the ID of an item of kind: `<kind>:` and its percent-encoded parts, joined with `/`.
func ItemID(kind string, parts ...string) string {
	encoded := make([]string, len(parts))
	for i, part := range parts {
		encoded[i] = percent(part)
	}
	return kind + ":" + strings.Join(encoded, "/")
}

// ColumnID is the ID of the column column of the table table (a table's ID): `column:<table>/<column>`.
func ColumnID(table, column string) string {
	return ItemID("column", table, column)
}

// Stable is names as a JSON list in canonical form, what tells two constraints on the same columns apart.
func Stable(names []string) string {
	if names == nil {
		names = []string{}
	}
	text, err := extractor.CanonicalJSON(names)
	if err != nil {
		// A list of strings always encodes.
		panic(err)
	}
	return string(text)
}

// Origin is where an item comes from: its evidence's kind (the extractor's name, say), the file and line it was read
// from, and how sure the extractor is of it.
type Origin struct {
	Evidence   string
	Source     string
	Line       int
	Confidence extractor.Confidence
}

// NewOrigin is an authoritative item read from source at line, with evidence of kind evidence.
func NewOrigin(evidence, source string, line int) Origin {
	return Origin{Evidence: evidence, Source: source, Line: line, Confidence: extractor.Authoritative}
}

// WithConfidence is the same origin, with confidence.
func (o Origin) WithConfidence(confidence extractor.Confidence) Origin {
	o.Confidence = confidence
	return o
}

func (o Origin) evidence() []extractor.Evidence {
	return []extractor.Evidence{{Kind: o.Evidence, Source: o.Source, Location: &extractor.Location{Line: o.Line}}}
}

// Table is a table as its constraints see it: its ID, and whether it has a column. A constraint constrains, and a
// foreign key links, only the columns their tables have.
type Table interface {
	// ID is the table's item ID.
	ID() string
	// HasColumn is whether the table has a column named name.
	HasColumn(name string) bool
}

// Constraint is a constraint on a table's columns: a primary key, a unique key, an index or a check. Its ID is
// `constraint:<table>/<kind>/<discriminator…>`, each part percent-encoded, so Discriminator is what tells two
// constraints of one kind on one table apart: a database name, or the columns ([Stable]) when there's none.
type Constraint struct {
	Kind          string
	Discriminator []string
	Label         string
	Columns       []string
	// Data is what its data holds besides its `table`, `type` and `columns`.
	Data map[string]any
}

// NewConstraint is a constraint of kind on columns, told apart by discriminator and labelled label.
func NewConstraint(kind, discriminator, label string, columns []string) Constraint {
	return Constraint{Kind: kind, Discriminator: []string{discriminator}, Label: label, Columns: columns, Data: map[string]any{}}
}

// PrimaryKeyOn is the primary key on columns, in order: `primary-key (<columns>)`, told apart by its columns.
func PrimaryKeyOn(columns []string) Constraint {
	return NewConstraint(PrimaryKey, Stable(columns), fmt.Sprintf("%s (%s)", PrimaryKey, strings.Join(columns, ", ")), columns)
}

// WithData is the same constraint, with data added to what its data holds.
func (c Constraint) WithData(data map[string]any) Constraint {
	merged := make(map[string]any, len(c.Data)+len(data))
	for key, value := range c.Data {
		merged[key] = value
	}
	for key, value := range data {
		merged[key] = value
	}
	c.Data = merged
	return c
}

// ForeignKey is a foreign key from its table's Columns to Target's References, paired by position. Its Target is nil
// when the table it names isn't in the extraction: the constraint is still drawn, linked to nothing.
type ForeignKey struct {
	Columns       []string
	References    []string
	Target        Table
	Discriminator []string
	Label         string
	// Data is what its data holds besides its `table`, `type`, `columns`, `target` and `references`.
	Data map[string]any
}

// NewForeignKey is a foreign key from columns to target's references, labelled `foreign-key (<columns>)` and told
// apart by its columns and named, what it names as its target: the target's ID, or the name it gives a table the
// extraction lacks.
func NewForeignKey(columns, references []string, target Table, named string) ForeignKey {
	return ForeignKey{
		Columns:       columns,
		References:    references,
		Target:        target,
		Discriminator: []string{Stable(columns) + "/" + named},
		Label:         fmt.Sprintf("%s (%s)", ForeignKeyType, strings.Join(columns, ", ")),
		Data:          map[string]any{},
	}
}

// WithData is the same foreign key, with data added to what its data holds.
func (k ForeignKey) WithData(data map[string]any) ForeignKey {
	merged := make(map[string]any, len(k.Data)+len(data))
	for key, value := range k.Data {
		merged[key] = value
	}
	for key, value := range data {
		merged[key] = value
	}
	k.Data = merged
	return k
}

// Emitter is the items of a database/v0 extraction, in the order they were added. An item whose ID is already there is
// never added twice: the first one stays, and the call that would add it returns false. Its zero value has no items.
type Emitter struct {
	entities      []extractor.Entity
	relationships []extractor.Relationship
	ids           map[string]bool
}

// claim is whether id is new, which it then isn't.
func (e *Emitter) claim(id string) bool {
	if e.ids == nil {
		e.ids = map[string]bool{}
	}
	if e.ids[id] {
		return false
	}
	e.ids[id] = true
	return true
}

// Has is whether an item has the ID id.
func (e *Emitter) Has(id string) bool {
	return e.ids[id]
}

// Entity adds an entity of kind with id, label and data, unless an item has its ID, and is whether it was added.
func (e *Emitter) Entity(kind, id, label string, data map[string]any, origin Origin) bool {
	if !e.claim(id) {
		return false
	}
	if data == nil {
		data = map[string]any{}
	}
	e.entities = append(e.entities, extractor.Entity{ID: id, Kind: kind, Label: label, Data: data, Confidence: origin.Confidence,
		Evidence: origin.evidence()})
	return true
}

// Relationship adds a relationship of kind from from to to, `<kind>:<from>/<to>/<discriminator>`, unless an item has
// its ID, and is its ID and whether it was added. Its data is written only when it holds something.
func (e *Emitter) Relationship(kind, from, to, discriminator string, data map[string]any, origin Origin) (string, bool) {
	id := ItemID(kind, from, to, discriminator)
	if !e.claim(id) {
		return id, false
	}
	relationship := extractor.Relationship{ID: id, Kind: kind, From: from, To: to, Confidence: origin.Confidence,
		Evidence: origin.evidence()}
	if len(data) > 0 {
		relationship.Data = data
	}
	e.relationships = append(e.relationships, relationship)
	return id, true
}

// Column adds the column name of table, labelled with its name, its data data and its `table`, and the table's
// `contains` link to it; its ID, and whether it was added.
func (e *Emitter) Column(table Table, name string, data map[string]any, origin Origin) (string, bool) {
	fields := map[string]any{"table": table.ID()}
	for key, value := range data {
		fields[key] = value
	}
	id := ColumnID(table.ID(), name)
	if !e.Entity("column", id, name, fields, origin) {
		return id, false
	}
	e.Relationship("contains", table.ID(), id, "", nil, origin)
	return id, true
}

// Constraint adds constraint on table, the table's `contains` link to it and its `constrains` link to each of its
// columns the table has; its ID, and whether it was added.
func (e *Emitter) Constraint(table Table, constraint Constraint, origin Origin) (string, bool) {
	columns := constraint.Columns
	if columns == nil {
		columns = []string{}
	}
	data := map[string]any{"table": table.ID(), "type": constraint.Kind, "columns": columns}
	for key, value := range constraint.Data {
		data[key] = value
	}
	id := ItemID("constraint", append([]string{table.ID(), constraint.Kind}, constraint.Discriminator...)...)
	if !e.Entity("constraint", id, constraint.Label, data, origin) {
		return id, false
	}
	e.Relationship("contains", table.ID(), id, "", nil, origin)
	for _, name := range constraint.Columns {
		if table.HasColumn(name) {
			e.Relationship("constrains", id, ColumnID(table.ID(), name), "", nil, origin)
		}
	}
	return id, true
}

// ForeignKey adds key on table as a [ForeignKeyType] constraint ([Emitter.Constraint]) and, when its target is in the
// extraction, its `references` link to the target and a `foreign-key` link from each of its columns to the one it
// references, where both tables have them; the constraint's ID, and whether it was added.
func (e *Emitter) ForeignKey(table Table, key ForeignKey, origin Origin) (string, bool) {
	references := key.References
	if references == nil {
		references = []string{}
	}
	var target any
	if key.Target != nil {
		target = key.Target.ID()
	}
	data := map[string]any{"target": target, "references": references}
	for name, value := range key.Data {
		data[name] = value
	}
	constraint := Constraint{Kind: ForeignKeyType, Discriminator: key.Discriminator, Label: key.Label, Columns: key.Columns, Data: data}
	id, added := e.Constraint(table, constraint, origin)
	if !added || key.Target == nil {
		return id, added
	}
	e.Relationship("references", id, key.Target.ID(), "", nil, origin)
	for i, column := range key.Columns {
		if i >= len(key.References) {
			break
		}
		reference := key.References[i]
		if table.HasColumn(column) && key.Target.HasColumn(reference) {
			e.Relationship(ForeignKeyType, ColumnID(table.ID(), column), ColumnID(key.Target.ID(), reference), id, nil, origin)
		}
	}
	return id, true
}

// ManyToMany adds the `many-to-many` link between the tables a and b through through (a join table's name), from the
// one whose ID sorts first, so either side declaring it adds the same link; its ID, and whether it was added.
func (e *Emitter) ManyToMany(a, b, through string, data map[string]any, origin Origin) (string, bool) {
	from, to := a, b
	if a > b {
		from, to = b, a
	}
	return e.Relationship("many-to-many", from, to, through, data, origin)
}

// Finish is the entities and relationships, in the order they were added.
func (e *Emitter) Finish() ([]extractor.Entity, []extractor.Relationship) {
	return e.entities, e.relationships
}
