package extractor

// A declaration's written form (api/v0's data.written, docs/design/signature-pieces.md): its text as its language
// writes it, as ordered fragments that join to exactly data.signature.

import "strings"

// WrittenFragment is one fragment of a declaration's written form: its text, never empty; the JSON Pointer of the
// contract structure it belongs to, if any; and what it is, lexically (keyword, name, parameter, label, receiver,
// type, literal, operator or separator), if anything.
type WrittenFragment struct {
	Text string `json:"text"`
	Of   string `json:"of,omitempty"`
	Kind string `json:"kind,omitempty"`
}

// Written is a declaration's written form, built a fragment at a time, so [Written.Signature] and
// [Written.Fragments] (data.written) come from the same calls and always agree. Its zero value is empty and ready.
type Written struct {
	fragments []WrittenFragment
}

// Push appends text, belonging to the contract structure of (a JSON Pointer; empty for none) and of kind kind
// (empty for none). Empty text appends nothing.
func (w *Written) Push(text, of, kind string) *Written {
	if text != "" {
		w.fragments = append(w.fragments, WrittenFragment{Text: text, Of: of, Kind: kind})
	}
	return w
}

// Signature is the declaration's text: the fragments' texts joined, data.signature.
func (w *Written) Signature() string {
	return WrittenText(w.fragments, "")
}

// Fragments is a copy of the fragments so far, in order: data.written.
func (w *Written) Fragments() []WrittenFragment {
	return append([]WrittenFragment{}, w.fragments...)
}

// belongsTo is whether a fragment belonging to of belongs to structure: that pointer, or one inside it.
func belongsTo(of, structure string) bool {
	rest, found := strings.CutPrefix(of, structure)
	return of != "" && found && (rest == "" || strings.HasPrefix(rest, "/"))
}

// WrittenText is a written form's text: every fragment's joined when of is empty, or else only the fragments that
// belong to the structure whose JSON Pointer is of (whose Of is that pointer or one inside it).
func WrittenText(fragments []WrittenFragment, of string) string {
	var text strings.Builder
	for _, fragment := range fragments {
		if of == "" || belongsTo(fragment.Of, of) {
			text.WriteString(fragment.Text)
		}
	}
	return text.String()
}
