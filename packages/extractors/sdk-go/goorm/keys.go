package goorm

// Foreign keys: those GORM associations declare, and those a `<table>_id` column's name implies.

import (
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor/database"
)

// keySuffix is the suffix of a column a foreign key is inferred for, after the table it names.
const keySuffix = "_id"

// foreignKey is a foreign key from columns to to's references, paired by position, told apart by its columns and to's
// ID.
func foreignKey(columns []string, to *card, references []string, data map[string]any) database.ForeignKey {
	return database.NewForeignKey(columns, references, to, to.id).WithData(data)
}

// fieldList is a tag's comma-separated field names (`TenantID,UserID`).
func fieldList(value string) []string {
	var fields []string
	for _, field := range strings.Split(value, ",") {
		if field = strings.TrimSpace(field); field != "" {
			fields = append(fields, field)
		}
	}
	return fields
}

// columnsOf is the columns of fields in model, in order; none unless every field is one of its columns.
func columnsOf(model *Model, fields []string) ([]string, bool) {
	columns := make([]string, 0, len(fields))
	for _, field := range fields {
		column, ok := model.ColumnOfField(field)
		if !ok {
			return nil, false
		}
		columns = append(columns, column.Name)
	}
	return columns, len(columns) > 0
}

// keyFields are a model's primary key columns' fields, in order.
func keyFields(model *Model) []string {
	var fields []string
	for _, column := range model.Columns {
		if column.PrimaryKey {
			fields = append(fields, column.Field)
		}
	}
	return fields
}

// referenced is the columns an association's key references in model: the tag's references fields, else its primary
// key.
func referenced(model *Model, references *string) ([]string, bool) {
	if references != nil {
		return columnsOf(model, fieldList(*references))
	}
	return columnsOf(model, keyFields(model))
}

// keyedColumn is a table's column a foreign key keys.
type keyedColumn struct {
	table, column string
}

// drawAssociation draws the GORM association's foreign key: on its own table (belongs-to) when it has the key's
// fields, else on the target's (has-one, has-many), as GORM decides; or a many-to-many link through its join table. A
// composite key (`foreignKey:TenantID,UserID;references:TenantID,ID`, or a composite primary key) pairs its fields by
// position. It is the columns it keys.
func drawAssociation(emitter *database.Emitter, owner *card, association Association, tables map[Key]*card) []keyedColumn {
	target, ok := tables[association.Target]
	if !ok {
		return nil
	}
	spec := association.Spec
	extra := func(kind string) map[string]any {
		return map[string]any{"association": kind + " " + association.Field}
	}
	origin := declaredAt(association.Source, association.Line)
	if association.Shape == Many && spec.ManyToMany != nil {
		data := map[string]any{"association": association.Field, "joinTable": *spec.ManyToMany}
		emitter.ManyToMany(owner.id, target.id, *spec.ManyToMany, data, origin)
		return nil
	}
	keyed := func(table *card, columns []string) []keyedColumn {
		found := make([]keyedColumn, len(columns))
		for i, column := range columns {
			found[i] = keyedColumn{table.id, column}
		}
		return found
	}
	// belongs-to: this model holds `<Field><TargetKey>` for each of the target's key fields (or the tag's foreignKey).
	if association.Shape == One {
		var fields []string
		if spec.ForeignKey != nil {
			fields = fieldList(*spec.ForeignKey)
		} else {
			for _, key := range keyFields(target.model) {
				fields = append(fields, association.Field+key)
			}
		}
		columns, hasColumns := columnsOf(owner.model, fields)
		references, hasReferences := referenced(target.model, spec.References)
		if hasColumns && hasReferences && len(columns) == len(references) {
			emitter.ForeignKey(owner, foreignKey(columns, target, references, extra("belongs-to")), origin)
			return keyed(owner, columns)
		}
	}
	// has-one, has-many: the target holds `<Owner><OwnerKey>` for each of this model's key fields.
	var fields []string
	if spec.ForeignKey != nil {
		fields = fieldList(*spec.ForeignKey)
	} else {
		for _, key := range keyFields(owner.model) {
			fields = append(fields, owner.model.Key.Name+key)
		}
	}
	columns, hasColumns := columnsOf(target.model, fields)
	references, hasReferences := referenced(owner.model, spec.References)
	if !hasColumns || !hasReferences || len(columns) != len(references) {
		return nil
	}
	kind := "has-many"
	if association.Shape == One {
		kind = "has-one"
	}
	emitter.ForeignKey(target, foreignKey(columns, owner, references, extra(kind)), origin)
	return keyed(target, columns)
}

// namedTable is the table a `<name>_id` column names: one given the name `<name>`, or GORM's plural of it, and only
// then one a stage renamed to either. A column is written against the names the code gives tables, so with a `shop_`
// prefix `shop_user_id` is ShopUser's (given `shop_users`), not User's (now `shop_users`, or `shop_user`).
func namedTable(column string, given, renamed map[string]*card) (*card, bool) {
	name, ok := strings.CutSuffix(column, keySuffix)
	if !ok || name == "" {
		return nil, false
	}
	// The plural only when the name itself isn't a table's.
	plural := ""
	for _, byName := range []map[string]*card{given, renamed} {
		if table, ok := byName[name]; ok {
			return table, true
		}
		if plural == "" {
			plural = Plural(name)
		}
		if table, ok := byName[plural]; ok {
			return table, true
		}
	}
	return nil, false
}
