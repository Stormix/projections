package database_test

import (
	"reflect"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor/database"
)

// card is a table as a test declares it: its ID and its columns.
type card struct {
	id      string
	columns []string
}

func (c card) ID() string { return c.id }

func (c card) HasColumn(name string) bool {
	for _, column := range c.columns {
		if column == name {
			return true
		}
	}
	return false
}

func table(name string, columns ...string) card {
	return card{database.ItemID("table", name), columns}
}

// links are the relationships as (kind, from, to).
func links(relationships []extractor.Relationship) [][3]string {
	found := [][3]string{}
	for _, relationship := range relationships {
		found = append(found, [3]string{relationship.Kind, relationship.From, relationship.To})
	}
	return found
}

var origin = database.NewOrigin("test", "schema.sql", 1)

func TestAConstraintConstrainsOnlyTheColumnsItsTableHas(t *testing.T) {
	users := table("users", "email")
	columns := []string{"email", "tenant"}
	var emitter database.Emitter
	id, added := emitter.Constraint(users, database.NewConstraint("unique", "users_email", "users_email", columns), origin)
	if !added || id != "constraint:table%3Ausers/unique/users_email" {
		t.Fatalf("%s %v", id, added)
	}
	// The same constraint again is no second item.
	if _, again := emitter.Constraint(users, database.NewConstraint("unique", "users_email", "users_email", columns), origin); again {
		t.Error("added twice")
	}
	entities, relationships := emitter.Finish()
	want := map[string]any{"table": "table:users", "type": "unique", "columns": []string{"email", "tenant"}}
	if len(entities) != 1 || !reflect.DeepEqual(entities[0].Data, want) {
		t.Errorf("%+v", entities)
	}
	if got := links(relationships); !reflect.DeepEqual(got, [][3]string{
		{"contains", "table:users", id},
		{"constrains", id, "column:table%3Ausers/email"},
	}) {
		t.Errorf("%v", got)
	}
}

func TestAForeignKeyLinksTheColumnsBothTablesHaveAndOneToAMissingTableOnlyItsOwn(t *testing.T) {
	accounts := table("accounts", "id")
	posts := table("posts", "account_id", "tenant_id")
	columns, references := []string{"account_id", "tenant_id"}, []string{"id", "tenant_id"}
	var emitter database.Emitter
	id, _ := emitter.ForeignKey(posts, database.NewForeignKey(columns, references, accounts, accounts.ID()), origin.WithConfidence(extractor.Derived))
	orphan, _ := emitter.ForeignKey(posts, database.NewForeignKey(columns[:1], references[:1], nil, "Billing.Account"), origin)
	entities, relationships := emitter.Finish()
	if entities[0].Confidence != extractor.Derived || entities[0].Label != "foreign-key (account_id, tenant_id)" ||
		entities[0].Data["target"] != "table:accounts" || entities[1].Data["target"] != nil {
		t.Errorf("%+v", entities)
	}
	if got := links(relationships); !reflect.DeepEqual(got, [][3]string{
		{"contains", "table:posts", id},
		{"constrains", id, "column:table%3Aposts/account_id"},
		{"constrains", id, "column:table%3Aposts/tenant_id"},
		{"references", id, "table:accounts"},
		{"foreign-key", "column:table%3Aposts/account_id", "column:table%3Aaccounts/id"},
		{"contains", "table:posts", orphan},
		{"constrains", orphan, "column:table%3Aposts/account_id"},
	}) {
		t.Errorf("%v", got)
	}
}

func TestAManyToManyLinkIsTheSameFromEitherSide(t *testing.T) {
	var emitter database.Emitter
	if _, added := emitter.ManyToMany("table:b", "table:a", "a_b", nil, origin); !added {
		t.Error("not added")
	}
	if _, added := emitter.ManyToMany("table:a", "table:b", "a_b", nil, origin); added {
		t.Error("added twice")
	}
	_, relationships := emitter.Finish()
	if got := links(relationships); !reflect.DeepEqual(got, [][3]string{{"many-to-many", "table:a", "table:b"}}) {
		t.Errorf("%v", got)
	}
}

func TestAnIDPartIsPercentEncodedByteByByte(t *testing.T) {
	if got := database.ItemID("table", "köy", "a/b c", "-_.!~*'()"); got != "table:k%C3%B6y/a%2Fb%20c/-_.!~*'()" {
		t.Error(got)
	}
	if got := database.Stable([]string{"a\"b", "c"}); got != `["a\"b","c"]` {
		t.Error(got)
	}
}
