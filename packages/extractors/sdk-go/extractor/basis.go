package extractor

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Basis is what a generated value was generated from: named parts, each a nonempty string of at most
// [MaxBasisPartBytes] bytes. Store it in the item's data beside the value, and declare it with a [Volatile] whose
// Generated is true and whose Basis points at it.
type Basis map[string]string

var partName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,63}$`)

// SHA256 is "sha256:" and the lowercase hex SHA-256 of text.
func SHA256(text []byte) string {
	sum := sha256.Sum256(text)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// A BasisOption changes how [NewBasis] records its parts.
type BasisOption func(*basisOptions)

type basisOptions struct{ verbatim []string }

// Verbatim keeps the named parts as written instead of hashing them, so a change can say which model replaced
// which. Without it, NewBasis keeps model verbatim; Verbatim() with no names hashes every part.
func Verbatim(names ...string) BasisOption {
	return func(options *basisOptions) { options.verbatim = names }
}

// NewBasis is a basis from what a value was generated from: each part hashed (a string as its UTF-8 bytes, anything
// else as its canonical JSON), except the parts kept verbatim (by default model). Put in the source the model read,
// the prompt (with its examples and parameters) and, when a model change should count, the pinned model ID; never
// seeds, timestamps or credentials.
func NewBasis(parts map[string]any, options ...BasisOption) (Basis, error) {
	settings := basisOptions{verbatim: []string{"model"}}
	for _, option := range options {
		option(&settings)
	}
	if len(parts) == 0 || len(parts) > MaxBasisParts {
		return nil, errors.New(say(messageBasisPartCount, "maxBasisParts", strconv.Itoa(MaxBasisParts), "count", strconv.Itoa(len(parts))))
	}
	names := make([]string, 0, len(parts))
	for name := range parts {
		names = append(names, name)
	}
	slices.Sort(names)
	basis := make(Basis, len(parts))
	for _, name := range names {
		if !partName.MatchString(name) {
			return nil, errors.New(say(messageBasisPartName, "name", quoted(name)))
		}
		value := parts[name]
		if slices.Contains(settings.verbatim, name) {
			text, ok := value.(string)
			if !ok || text == "" || len(text) > MaxBasisPartBytes {
				return nil, errors.New(say(messageBasisVerbatimPart, "name", name, "maxBasisPartBytes", strconv.Itoa(MaxBasisPartBytes)))
			}
			basis[name] = text
			continue
		}
		if text, ok := value.(string); ok {
			basis[name] = SHA256([]byte(text))
			continue
		}
		text, err := CanonicalJSON(value)
		if err != nil {
			return nil, fmt.Errorf("Basis part %s: %w", name, err)
		}
		basis[name] = SHA256(text)
	}
	return basis, nil
}

// BasisDigest is a basis's digest: "sha256:" over its canonical JSON. With a declared path, the generation store's
// key.
func BasisDigest(basis Basis) string {
	parts := make(map[string]any, len(basis))
	for name, value := range basis {
		parts[name] = value
	}
	text, _ := CanonicalJSON(parts) // Strings always encode.
	return SHA256(text)
}

// Generations holds earlier generated values, by declared path and basis: the generation store's snapshot.
type Generations struct {
	values map[string]json.RawMessage
}

// LoadGenerations reads the generation store's snapshot the request names (Request.Generations), or gives an empty
// one: the first run, --regenerate, or a runner that keeps no store. It never fails a run over the store: an
// unreadable snapshot is empty, and a damaged line is skipped, so its value is generated again.
func LoadGenerations(r *Request) *Generations {
	g := &Generations{values: map[string]json.RawMessage{}}
	if r == nil || r.Generations == nil || r.Generations.File == "" {
		return g
	}
	file, err := os.Open(r.Generations.File)
	if err != nil {
		return g
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64*1024), 64*1024*1024)
	for scanner.Scan() {
		line := scanner.Bytes()
		if strings.TrimSpace(string(line)) == "" {
			continue
		}
		var entry struct {
			Path  *string         `json:"path"`
			Basis *string         `json:"basis"`
			Value json.RawMessage `json:"value"`
		}
		if json.Unmarshal(line, &entry) != nil || entry.Path == nil || entry.Basis == nil || entry.Value == nil {
			continue
		}
		// As the extractor wrote it: the store holds what Write wrote ("Reserved forms").
		g.values[key(*entry.Path, *entry.Basis)] = asWritten(entry.Value)
	}
	return g
}

func key(path, digest string) string {
	return path + "\x00" + digest
}

// Len is how many values the snapshot holds.
func (g *Generations) Len() int {
	return len(g.values)
}

// Get is the stored value, as JSON, for a declaration's path (its pattern, * segments and all) and a basis, and
// whether there is one.
func (g *Generations) Get(path string, basis Basis) (json.RawMessage, bool) {
	value, ok := g.values[key(path, BasisDigest(basis))]
	return value, ok
}

// Generate is the stored value for path and basis when there is one that decodes into T; otherwise produce's,
// generated now. In an untyped value (any), a number is a float64, as encoding/json gives one, except a number past
// JavaScript's safe-integer range, which a writer only writes as an exact number: that is a json.Number of its text,
// or, for a double's text no float64 writes (1e+400), a value of its own type that marshals as that text; Write writes
// either back as it was. A typed field (an int64, a json.Number, a *big.Int) decodes as encoding/json
// decodes it.
func Generate[T any](g *Generations, path string, basis Basis, produce func() (T, error)) (T, error) {
	if stored, ok := g.Get(path, basis); ok {
		var value T
		if decodeNumbers(stored, &value) == nil {
			plainNumbers(reflect.ValueOf(&value).Elem())
			return value, nil
		}
	}
	return produce()
}

// replace sets an interface to value where it can hold it: an interface with methods (one a custom unmarshaler filled,
// a fmt.Stringer holding a json.Number) keeps what it holds rather than take a float64 it can't.
func replace(of, value reflect.Value) {
	if of.CanSet() && value.Type().AssignableTo(of.Type()) {
		of.Set(value)
	}
}

// plainNumbers turns each json.Number an untyped value (an interface) holds within JavaScript's safe-integer range into
// the float64 encoding/json gives for it, and each past it a heldNumber when it is a double's text no float64 writes
// ([heldOrNumber]), at any depth.
func plainNumbers(of reflect.Value) {
	switch of.Kind() {
	case reflect.Interface:
		if of.IsNil() {
			return
		}
		inner := of.Elem()
		if number, ok := inner.Interface().(json.Number); ok {
			if float, err := strconv.ParseFloat(string(number), 64); err == nil && math.Abs(float) <= safeInteger {
				replace(of, reflect.ValueOf(float))
			} else {
				replace(of, reflect.ValueOf(heldOrNumber(number)))
			}
			return
		}
		// What an interface holds isn't addressable: change a copy, then put it back.
		copied := reflect.New(inner.Type()).Elem()
		copied.Set(inner)
		plainNumbers(copied)
		if of.CanSet() {
			of.Set(copied)
		}
	case reflect.Pointer:
		if !of.IsNil() {
			plainNumbers(of.Elem())
		}
	case reflect.Struct:
		for index := range of.NumField() {
			if of.Type().Field(index).IsExported() {
				plainNumbers(of.Field(index))
			}
		}
	case reflect.Slice, reflect.Array:
		for index := range of.Len() {
			plainNumbers(of.Index(index))
		}
	case reflect.Map:
		iterator := of.MapRange()
		for iterator.Next() {
			value := reflect.New(of.Type().Elem()).Elem()
			value.Set(iterator.Value())
			plainNumbers(value)
			of.SetMapIndex(iterator.Key(), value)
		}
	}
}

// asWritten is a stored value as the extractor wrote it ([decoded]), as JSON; the value as it is when it isn't JSON.
func asWritten(stored json.RawMessage) json.RawMessage {
	var value any
	if decodeNumbers(stored, &value) != nil {
		return slices.Clone(stored)
	}
	text, err := marshal(decoded(value))
	if err != nil {
		return slices.Clone(stored)
	}
	return text
}
