package goorm

import "testing"

func TestANameWithLettersBeyondASCIIPluralizes(t *testing.T) {
	for given, want := range map[string]string{"köy": "köies", "çay": "çays", "y": "ys"} {
		if got := Plural(given); got != want {
			t.Errorf("%s is %s, not %s", given, got, want)
		}
	}
}

func TestXormMappers(t *testing.T) {
	for _, given := range []struct {
		mapper     Mapper
		name, want string
	}{
		{Snake, "UserID", "user_i_d"},
		{Gonic, "UserID", "user_id"},
		{Gonic, "ActionRunnerGroup", "action_runner_group"},
		{Gonic, "HTTPServer", "http_server"},
		{Gonic, "ID", "id"},
		{Same, "UserID", "UserID"},
	} {
		if got := given.mapper.Map(given.name); got != given.want {
			t.Errorf("%s is %s, not %s", given.name, got, given.want)
		}
	}
}

func TestGormNaming(t *testing.T) {
	for given, want := range map[string]string{"UserID": "user_id", "ID": "id", "CreatedAt": "created_at", "APIKey": "api_key", "OrderItem": "order_item"} {
		if got := GormName(given); got != want {
			t.Errorf("%s is %s, not %s", given, got, want)
		}
	}
	// A byte beyond ASCII is the character of its number, as the reader has always written it.
	if got := GormName("Köy"); got != "k\u00c3\u00b6y" {
		t.Errorf("Köy is %q", got)
	}
	for given, want := range map[string]string{
		"order_item": "order_items", "category": "categories", "address": "addresses", "person": "people", "box": "boxes", "key": "keys",
	} {
		if got := Plural(given); got != want {
			t.Errorf("%s is %s, not %s", given, got, want)
		}
	}
}

func TestACaseSplitsWordsAsORMsDo(t *testing.T) {
	for _, given := range []struct {
		c          Case
		name, want string
	}{
		{SnakeCase, "orderDate", "order_date"},
		{SnakeCase, "HTTPServerID", "http_server_id"},
		{SnakeCase, "line2Item", "line2_item"},
		{CamelCase, "order_line", "orderLine"},
		{PascalCase, "order-line", "OrderLine"},
		{SnakeCase, "users", "users"},
		{SnakeCase, "caféPrice", "café_price"},
		{PascalCase, "über_name", "ÜberName"},
		{CamelCase, "Ärger_größe", "ärgerGröße"},
		{KeepCase, "Order_Line", "Order_Line"},
		// A character whose case is more than one character expands, as Unicode's special casing says.
		{PascalCase, "ßeta", "SSeta"},
		{SnakeCase, "İtem", "i\u0307tem"},
		{PascalCase, "ﬁle_name", "FIleName"},
	} {
		if got := given.c.Apply(given.name); got != given.want {
			t.Errorf("%s is %s, not %s", given.name, got, given.want)
		}
	}
}

func TestNamesBeyondASCIIAreReadACharacterAtATime(t *testing.T) {
	if got := initialisms("UserIDÜber"); got != "UserIdÜber" {
		t.Errorf("%s", got)
	}
}
