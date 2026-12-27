package extractor

import (
	"encoding/json"
	"testing"
)

func TestAWrittenFormsSignatureIsItsFragmentsTextAndAStructuresTextIsItsFragments(t *testing.T) {
	const parameters = "/signatures/0/parameters"
	const first, second = parameters + "/0", parameters + "/1"
	var written Written
	written.
		Push("func ", "", "keyword").
		Push("F", "", "name").
		Push("(", parameters, "").
		Push("a", first, "parameter").
		Push(" ", first, "").
		Push("string", first+"/type", "type").
		Push(", ", parameters, "separator").
		Push("b", second, "parameter").
		Push("", second, "").
		Push(" ", second, "").
		Push("int", second+"/type", "type").
		Push(")", parameters, "").
		Push(" ", "/signatures/0", "").
		Push("bool", "/signatures/0/returns", "type")
	if got, want := written.Signature(), "func F(a string, b int) bool"; got != want {
		t.Fatalf("Signature() = %q, want %q", got, want)
	}
	fragments := written.Fragments()
	for _, fragment := range fragments {
		if fragment.Text == "" {
			t.Fatalf("empty text appended a fragment: %+v", fragments)
		}
	}
	if got, want := fragments[2], (WrittenFragment{Text: "(", Of: parameters}); got != want {
		t.Fatalf("fragments[2] = %+v, want %+v", got, want)
	}
	for of, want := range map[string]string{
		"":              written.Signature(),
		second:          "b int",
		parameters:      "(a string, b int)",
		"/signatures/0": "(a string, b int) bool",
		// A pointer belongs to a structure segment by segment, never by a prefix of a segment.
		"/signatures/0/param": "",
	} {
		if got := WrittenText(fragments, of); got != want {
			t.Errorf("WrittenText(%q) = %q, want %q", of, got, want)
		}
	}
}

func TestAnEmptyWrittenFormIsAnEmptyListNotNull(t *testing.T) {
	var written Written
	encoded, err := json.Marshal(written.Push("", "", "").Fragments())
	if err != nil || string(encoded) != "[]" {
		t.Fatalf("got %s, %v; want []", encoded, err)
	}
}
