package extractor

import (
	"encoding/json"
	"strconv"
	"strings"
)

// The reader for what the exact-number writer (exact.go) wrote: a generated value the generation store replays.

// heldNumber is a double's text an exact number held that no float64 writes (1e+400, or more digits than a double
// has), as the reader gives it: encoding/json writes it as that number, and Write writes its text back unchanged.
type heldNumber string

// MarshalJSON writes the number's text.
func (h heldNumber) MarshalJSON() ([]byte, error) { return []byte(h), nil }

// String is the number's text.
func (h heldNumber) String() string { return string(h) }

// Float64 is the nearest float64, as json.Number gives it.
func (h heldNumber) Float64() (float64, error) { return strconv.ParseFloat(string(h), 64) }

// exactValue is the number an exact number's text holds, as a json.Number of that text, and false for text that isn't
// canonical ("n/a", "007", "1E+20"), which holds no number.
func exactValue(text string) (any, bool) {
	if canonicalInteger.MatchString(text) || exponentPattern.MatchString(text) {
		return json.Number(text), true
	}
	return nil, false
}

// heldOrNumber is number as Generate gives it in an untyped value: a heldNumber when it is a double's text no float64 writes,
// which only an exact number a writer wrote holds; number itself otherwise.
func heldOrNumber(number json.Number) any {
	text := string(number)
	if float, err := strconv.ParseFloat(text, 64); exponentPattern.MatchString(text) && (err != nil || exactFloat(float) != text) {
		return heldNumber(text)
	}
	return number
}

// decoded is value as an extractor holds it, read back from what a writer wrote: each exact number as a json.Number of
// its text ([exactValue]), which Write writes back as it was, and each escaped key with one ~ less. An exactNumber
// object whose text isn't canonical is an ordinary object.
func decoded(value any) any {
	switch value := value.(type) {
	case []any:
		items := make([]any, len(value))
		for index, item := range value {
			items[index] = decoded(item)
		}
		return items
	case map[string]any:
		if text, ok := value[exactNumber].(string); ok && len(value) == 1 {
			if number, ok := exactValue(text); ok {
				return number
			}
		}
		plain := make(map[string]any, len(value))
		for key, item := range value {
			if len(value) == 1 && strings.HasPrefix(key, "~") && collides(key) {
				key = key[1:]
			}
			plain[key] = decoded(item)
		}
		return plain
	}
	return value
}
