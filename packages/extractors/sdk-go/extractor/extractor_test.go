package extractor

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// The same digests the TypeScript and Rust SDKs' tests expect (packages/sdk/test/extractor.test.ts).
const cartDigest = "sha256:02c585f6060308c569e5b1258bb4fa5198e1dc491f9424f3687c5d58b2a8d8d9"

func cart(t *testing.T) Basis {
	t.Helper()
	basis, err := NewBasis(map[string]any{"input": "class Cart {}", "prompt": "Summarize.", "model": "fake-summarizer@1"})
	if err != nil {
		t.Fatal(err)
	}
	return basis
}

func TestABasisHashesItsPartsAndKeepsTheModelVerbatim(t *testing.T) {
	want := Basis{
		"input":  "sha256:b6a57a5700a3228e12314dc29a611932d30a15d9a470859b7fa27d071bb07c8d",
		"prompt": "sha256:af639d92c6b7997ae8f55fee998ce444d8077f9bface7147a210656046b058ab",
		"model":  "fake-summarizer@1",
	}
	if got := cart(t); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	if got := BasisDigest(cart(t)); got != cartDigest {
		t.Fatalf("digest %s, want %s", got, cartDigest)
	}
	context, err := NewBasis(map[string]any{"context": map[string]any{"files": []string{"a", "b"}}})
	if err != nil || context["context"] != "sha256:91ebe95a33b44a953051c279ae1082f32291926c51001f2d3d8db846ef56ba97" {
		t.Fatalf("a non-string part hashes as canonical JSON: %v, %v", context, err)
	}
	hashed, err := NewBasis(map[string]any{"model": "m@2"}, Verbatim())
	if err != nil || hashed["model"] != "sha256:3af2c7166bce4d6b5bda3829309bfb57442fe71514c2305ea005b8e9d141a379" {
		t.Fatalf("Verbatim() hashes every part: %v, %v", hashed, err)
	}
}

func TestABasisChecksItsLimits(t *testing.T) {
	many := map[string]any{}
	for n := range MaxBasisParts + 1 {
		many[fmt.Sprintf("p%d", n)] = "x"
	}
	for _, parts := range []map[string]any{
		{},
		many,
		{"9lives": "x"},
		{"model": strings.Repeat("x", MaxBasisPartBytes+1)},
		{"model": 1},
		{"input": math.Inf(1)},
	} {
		if _, err := NewBasis(parts); err == nil {
			t.Errorf("NewBasis accepted %v", parts)
		}
	}
}

func TestCanonicalJSONIsRFC8785(t *testing.T) {
	value := map[string]any{
		"b": []any{1, 2.5, math.Copysign(0, -1), "é\u2028<\x01"},
		"a": nil,
		"é": true,
		"z": map[string]any{"y": 1e21, "x": 1e-7, "w": 0.000001, "v": json.Number("100")},
		"😀": 1,
		"～": 2,
	}
	got, err := CanonicalJSON(value)
	want := `{"a":null,"b":[1,2.5,0,"é` + "\u2028" + `<\u0001"],"z":{"v":100,"w":0.000001,"x":1e-7,"y":1e+21},"é":true,"😀":1,"～":2}`
	if err != nil || string(got) != want {
		t.Fatalf("got %s (%v), want %s", got, err, want)
	}
	if _, err := CanonicalJSON(math.NaN()); err == nil {
		t.Fatal("NaN has no JSON")
	}
}

func TestIDsSortInUTF16CodeUnitOrder(t *testing.T) {
	ids := []string{"～", "😀", "b", "a", "ab", ""}
	slices.SortFunc(ids, CompareUTF16)
	if want := []string{"", "a", "ab", "b", "😀", "～"}; !slices.Equal(ids, want) {
		t.Fatalf("got %q, want %q", ids, want)
	}
	if CompareUTF16("😀", "😁") >= 0 || CompareUTF16("😁", "😀") <= 0 || CompareUTF16("😀", "😀") != 0 {
		t.Fatal("characters above U+FFFF keep their order")
	}
}

func TestGenerationsReuseAStoredValueByDeclaredPathAndBasis(t *testing.T) {
	file := filepath.Join(t.TempDir(), "generations.jsonl")
	lines := []string{
		`{"path":"/data/summary","basis":"` + cartDigest + `","value":"Holds a cart."}`,
		"not json",
		`{"path":"/data/title","basis":"` + cartDigest + `","value":{"short":"Cart"}}`,
		"",
	}
	if err := os.WriteFile(file, []byte(strings.Join(lines, "\n")), 0o600); err != nil {
		t.Fatal(err)
	}
	store := LoadGenerations(&Request{Generations: &GenerationSnapshot{File: file}})
	if store.Len() != 2 {
		t.Fatalf("%d values, want 2", store.Len())
	}
	if value, ok := store.Get("/data/title", cart(t)); !ok || string(value) != `{"short":"Cart"}` {
		t.Fatalf("got %s, %v", value, ok)
	}
	if _, ok := store.Get("/data/other", cart(t)); ok {
		t.Fatal("another path with the same basis is another value")
	}
	calls := 0
	produce := func() (string, error) {
		calls++
		return "Fresh.", nil
	}
	if value, _ := Generate(store, "/data/summary", cart(t), produce); value != "Holds a cart." {
		t.Fatalf("got %q", value)
	}
	bag, _ := NewBasis(map[string]any{"input": "class Bag {}"})
	if value, _ := Generate(store, "/data/summary", bag, produce); value != "Fresh." || calls != 1 {
		t.Fatalf("got %q after %d calls", value, calls)
	}
}

func TestAStoredNumberIsAFloat64UnlessItWasAnExactNumber(t *testing.T) {
	file := filepath.Join(t.TempDir(), "generations.jsonl")
	line := `{"path":"/data/n","basis":"` + cartDigest + `","value":{"plain":[1.5,9007199254740991],` +
		`"exact":{"exactNumber":"9223372036854775807"},"huge":{"exactNumber":"1e+400"}}}`
	if err := os.WriteFile(file, []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	store := LoadGenerations(&Request{Generations: &GenerationSnapshot{File: file}})
	none := func() (map[string]any, error) { return nil, errors.New("generated") }
	value, err := Generate(store, "/data/n", cart(t), none)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"plain": []any{1.5, float64(9007199254740991)},
		"exact": json.Number("9223372036854775807"),
		"huge":  heldNumber("1e+400"),
	}
	if !reflect.DeepEqual(value, want) {
		t.Fatalf("got %#v, want %#v", value, want)
	}
	type typed struct {
		Plain []float64
		Exact *big.Int
	}
	fields, err := Generate(store, "/data/n", cart(t), func() (typed, error) { return typed{}, errors.New("generated") })
	if err != nil || fields.Exact.String() != "9223372036854775807" || fields.Plain[1] != 9007199254740991 {
		t.Fatalf("got %+v, %v", fields, err)
	}
	// Written again, each is what was stored.
	var out bytes.Buffer
	if _, err := Write(&out, Extraction{Entities: []Entity{{ID: "a", Kind: "k", Label: "A", Data: value}}}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), `"exact":{"exactNumber":"9223372036854775807"},"huge":{"exactNumber":"1e+400"},"plain":[1.5,9007199254740991]`) {
		t.Fatalf("wrote %s", out.String())
	}
}

// hidden has a pointer-only marshaler that hides its field.
type hidden struct{ N int64 }

func (h *hidden) MarshalJSON() ([]byte, error) { return []byte(`{"n":9223372036854775807}`), nil }

func TestValuesEncodingJSONWritesItsOwnWayAreWrittenAsItWritesThem(t *testing.T) {
	type tagged struct {
		Number int64 `json:"exactNumber"`
	}
	var out bytes.Buffer
	_, err := Write(&out, Extraction{Metadata: map[string]any{
		"struct":  struct{ N int64 }{9223372036854775807},
		"raw":     json.RawMessage(`{"n":9223372036854775807,"tag":{"exactNumber":"1"}}`),
		"pointer": &hidden{N: 1},
		"escaped": tagged{Number: 1},
		"keys":    map[int]float64{1: 1e308},
		"plain":   struct{ N int }{1},
	}})
	if err != nil {
		t.Fatal(err)
	}
	want := `"metadata":{"escaped":{"~exactNumber":1},"keys":{"1":{"exactNumber":"1e+308"}},` +
		`"plain":{"N":1},"pointer":{"n":{"exactNumber":"9223372036854775807"}},` +
		`"raw":{"n":{"exactNumber":"9223372036854775807"},"tag":{"~exactNumber":"1"}},` +
		`"struct":{"N":{"exactNumber":"9223372036854775807"}}}}`
	if !strings.HasSuffix(strings.TrimSpace(out.String()), want) {
		t.Fatalf("wrote %s", out.String())
	}
}

// stringerHolder fills an interface with methods from its own JSON, as a custom unmarshaler may.
type stringerHolder struct{ Value fmt.Stringer }

func (h *stringerHolder) UnmarshalJSON([]byte) error {
	h.Value = json.Number("1")
	return nil
}

func TestAReplayedValueAnInterfaceWithMethodsHoldsIsKept(t *testing.T) {
	path := filepath.Join(t.TempDir(), "generations.jsonl")
	basis := Basis{"model": "m"}
	line, _ := json.Marshal(map[string]any{"path": "a", "basis": BasisDigest(basis), "value": map[string]any{"Value": 1}})
	if err := os.WriteFile(path, append(line, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}
	generations := LoadGenerations(&Request{Generations: &GenerationSnapshot{File: path}})
	value, err := Generate(generations, "a", basis, func() (stringerHolder, error) { return stringerHolder{}, nil })
	if err != nil || value.Value == nil || value.Value.String() != "1" {
		t.Fatalf("got %#v, %v", value, err)
	}
}

func TestItemsOnlyAPointerMarshalsAreWrittenAsTheirCollectionWritesThem(t *testing.T) {
	type holder struct{ H hidden }
	var out bytes.Buffer
	_, err := Write(&out, Extraction{Metadata: map[string]any{
		"items":  []hidden{{N: 1}},
		"fields": []holder{{H: hidden{N: 1}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	want := `"metadata":{"fields":[{"H":{"n":{"exactNumber":"9223372036854775807"}}}],` +
		`"items":[{"n":{"exactNumber":"9223372036854775807"}}]}}`
	if !strings.HasSuffix(strings.TrimSpace(out.String()), want) {
		t.Fatalf("wrote %s", out.String())
	}
}

func TestAValueThatHoldsItselfIsAnErrorNamingItsItem(t *testing.T) {
	cyclic := map[string]any{}
	cyclic["self"] = cyclic
	list := []any{nil}
	list[0] = list
	type node struct{ Next *node }
	looped := &node{}
	looped.Next = looped
	for name, value := range map[string]any{"map": cyclic, "slice": list, "pointer": looped} {
		entity := Entity{ID: "loop", Kind: "thing", Label: "Loop", Data: map[string]any{"value": value}}
		_, err := Write(io.Discard, Extraction{Entities: []Entity{entity}})
		if err == nil || !strings.Contains(err.Error(), `The item "loop" holds a value JSON can't represent`) {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

func TestANumberThatIsntJSONIsAnError(t *testing.T) {
	for _, text := range []string{"09007199254740992", "0x1p+60"} {
		entity := Entity{ID: "n", Kind: "thing", Label: "N", Data: map[string]any{"value": json.Number(text)}}
		if _, err := Write(io.Discard, Extraction{Entities: []Entity{entity}}); err == nil {
			t.Fatalf("%s was written", text)
		}
	}
}

func TestAFloatInAStructIsWrittenAsADoubleWhateverEncodingJSONSpellsIt(t *testing.T) {
	type Inner struct {
		Edge float64 `json:"edge"`
	}
	type limits struct {
		Inner
		Max     float64            `json:"max"`
		Big     float64            `json:"big"`
		Count   int64              `json:"count"`
		Small   float64            `json:"small"`
		Whole   float64            `json:"whole"`
		Any     any                `json:"any"`
		List    []float64          `json:"list"`
		Named   map[string]float64 `json:"named"`
		Pointer *float64           `json:"pointer"`
		Skipped float64            `json:"-"`
	}
	big := 9223372036854775808.0
	var out bytes.Buffer
	_, err := Write(&out, Extraction{Metadata: map[string]any{"limits": limits{
		Inner: Inner{Edge: 1e16}, Max: 1e20, Big: big, Count: 9223372036854775807, Small: 1.5, Whole: 1e15,
		Any: 1e20, List: []float64{1e20}, Named: map[string]float64{"x": 1e20}, Pointer: &big, Skipped: 1e20,
	}}})
	if err != nil {
		t.Fatal(err)
	}
	want := `"metadata":{"limits":{"any":{"exactNumber":"1e+20"},"big":{"exactNumber":"9.223372036854776e+18"},` +
		`"count":{"exactNumber":"9223372036854775807"},"edge":{"exactNumber":"1e+16"},"list":[{"exactNumber":"1e+20"}],` +
		`"max":{"exactNumber":"1e+20"},"named":{"x":{"exactNumber":"1e+20"}},` +
		`"pointer":{"exactNumber":"9.223372036854776e+18"},"small":1.5,"whole":1000000000000000}}}`
	if !strings.HasSuffix(strings.TrimSpace(out.String()), want) {
		t.Fatalf("wrote %s", out.String())
	}
}

func TestADocumentsNumberIsWrittenInItsCanonicalText(t *testing.T) {
	var out bytes.Buffer
	_, err := Write(&out, Extraction{Metadata: map[string]any{
		"long":    json.Number("9.2233720368547758e+18"),
		"digits":  json.Number("1.00000000000000000001e+20"),
		"capital": json.Number("1E+20"),
		"huge":    json.Number("1e400"),
		"wide":    json.Number("-1.50E+400"),
		"shifted": json.Number("0.0010e403"),
	}})
	if err != nil {
		t.Fatal(err)
	}
	want := `"metadata":{"capital":{"exactNumber":"1e+20"},"digits":{"exactNumber":"1e+20"},"huge":{"exactNumber":"1e+400"},` +
		`"long":{"exactNumber":"9.223372036854776e+18"},"shifted":{"exactNumber":"1e+400"},"wide":{"exactNumber":"-1.5e+400"}}}`
	if !strings.HasSuffix(strings.TrimSpace(out.String()), want) {
		t.Fatalf("wrote %s", out.String())
	}
}

func TestWritingAnExtractionTwiceWritesItAlikeAndLeavesItUnchanged(t *testing.T) {
	data := map[string]any{"big": int64(9223372036854775807), "literal": map[string]any{"exactNumber": "12"}}
	e := Extraction{Entities: []Entity{{ID: "a", Kind: "k", Label: "A", Data: data}}, Metadata: map[string]any{"big": uint64(18446744073709551615)}}
	var first, second bytes.Buffer
	if _, err := Write(&first, e); err != nil {
		t.Fatal(err)
	}
	if _, err := Write(&second, e); err != nil {
		t.Fatal(err)
	}
	if first.String() != second.String() || !strings.Contains(first.String(), `"literal":{"~exactNumber":"12"}`) {
		t.Fatalf("wrote %s, then %s", first.String(), second.String())
	}
	if !reflect.DeepEqual(data, map[string]any{"big": int64(9223372036854775807), "literal": map[string]any{"exactNumber": "12"}}) {
		t.Fatalf("the data changed: %#v", data)
	}
}

func TestWithoutASnapshotEveryValueIsGenerated(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing.jsonl")
	for _, request := range []*Request{nil, {}, {Generations: &GenerationSnapshot{File: missing}}} {
		store := LoadGenerations(request)
		value, err := Generate(store, "/data/summary", cart(t), func() (string, error) { return "New.", nil })
		if store.Len() != 0 || value != "New." || err != nil {
			t.Fatalf("got %d values, %q, %v", store.Len(), value, err)
		}
	}
}

func TestAnExtractionFillsInTheProtocolAndSortsItsItems(t *testing.T) {
	var out bytes.Buffer
	_, err := Write(&out, Extraction{
		Entities: []Entity{
			{ID: "b", Kind: "k", Label: "B <b>", Evidence: []Evidence{{Kind: "file", Source: "b.go", Location: &Location{Line: 3}}}},
			{ID: "a", Kind: "k", Label: "A", Confidence: Derived},
		},
		Relationships: []Relationship{{ID: "uses:a>b", Kind: "uses", From: "a", To: "b"}},
	})
	want := `{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"a","kind":"k","label":"A","confidence":"derived"},` +
		`{"id":"b","kind":"k","label":"B <b>","evidence":[{"kind":"file","source":"b.go","location":{"line":3}}]}],` +
		`"relationships":[{"id":"uses:a>b","kind":"uses","from":"a","to":"b"}]}`
	if err != nil || out.String() != want {
		t.Fatalf("got %s (%v), want %s", out.String(), err, want)
	}
	var empty bytes.Buffer
	if _, err := Write(&empty, Extraction{}); err != nil || empty.String() != `{"protocolVersion":0,"schema":"graph/v0","entities":[],"relationships":[]}` {
		t.Fatalf("an empty extraction: %s (%v)", empty.String(), err)
	}
}

func TestAnExtractionKeepsItsPresentationDeclarations(t *testing.T) {
	text := `{"protocolVersion":0,"schema":"graph/v0","entities":[],"relationships":[],"volatile":[{"path":"/data/ms"}],` +
		`"presentation":[{"field":"display"},{"collection":"relationships","kinds":["calls"],"field":"caption"}]}`
	var read Extraction
	if err := json.Unmarshal([]byte(text), &read); err != nil {
		t.Fatal(err)
	}
	want := []Presentation{{Field: "display"}, {Collection: "relationships", Kinds: []string{"calls"}, Field: "caption"}}
	if !reflect.DeepEqual(read.Presentation, want) {
		t.Fatalf("read %+v, want %+v", read.Presentation, want)
	}
	var out bytes.Buffer
	if _, err := Write(&out, read); err != nil || out.String() != text {
		t.Fatalf("got %s (%v), want %s", out.String(), err, text)
	}
}

func TestAnExtractionNamesTheItemWhoseValueJSONCantHold(t *testing.T) {
	var out bytes.Buffer
	_, err := Write(&out, Extraction{Entities: []Entity{{ID: "a", Kind: "k", Data: map[string]any{"ms": math.Inf(1)}}}})
	if err == nil || !strings.HasPrefix(err.Error(), `The item "a" holds a value JSON can't represent`) || out.Len() != 0 {
		t.Fatalf("got %v, wrote %q", err, out.String())
	}
}

func TestNormalizeLeavesItsArgumentAlone(t *testing.T) {
	given := Extraction{Entities: []Entity{{ID: "b", Kind: "k"}, {ID: "a", Kind: "k"}}}
	normalized, err := Normalize(given)
	if err != nil || given.Entities[0].ID != "b" || normalized.Entities[0].ID != "a" || normalized.Schema != DefaultSchema {
		t.Fatalf("got %+v from %+v (%v)", normalized, given, err)
	}
}

func TestARequestDecodesItsInputs(t *testing.T) {
	request, err := ReadRequest(strings.NewReader(`{"protocolVersion":0,"projection":{"id":"flags","definition":` +
		`{"id":"flags","inputs":{"file":"flags.yaml","depth":2}}},"repository":{"mode":"in-place","root":"/repo",` +
		`"revision":{"kind":"working-tree","ref":"WORKTREE","commit":"","dirty":true}},"capabilities":{"trusted":false,"network":false}}`))
	if err != nil {
		t.Fatal(err)
	}
	var inputs struct {
		File  string `json:"file"`
		Depth int    `json:"depth"`
	}
	if err := request.DecodeInputs(&inputs); err != nil || inputs.File != "flags.yaml" || inputs.Depth != 2 {
		t.Fatalf("got %+v (%v)", inputs, err)
	}
	if _, err := ReadRequest(strings.NewReader(`{"protocolVersion":0,"repository":{"root":1}}`)); err == nil ||
		!strings.HasPrefix(err.Error(), "The extractor request on stdin doesn't match the protocol: ") {
		t.Fatalf("a request of the wrong shape: %v", err)
	}
}

// Files lists the revision the way it is given: what Git lists in a checkout, everything in a copy without .git.
func TestFilesListsACheckoutTheWayGitDoesAndACopyWhole(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	base := t.TempDir()
	write := func(root string, files map[string]string) {
		for name, text := range files {
			path := filepath.Join(root, filepath.FromSlash(name))
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	checkout := filepath.Join(base, "checkout")
	tracked := map[string]string{
		".gitignore":                "node_modules/\n*.log\n",
		"a.txt":                     "a",
		"src/b.go":                  "b",
		"gone.txt":                  "x",
		"packages/app/package.json": "{}",
	}
	write(checkout, tracked)
	git := func(args ...string) {
		command := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.com",
			"-c", "commit.gpgsign=false", "-c", "core.fsmonitor=false"}, args...)...)
		command.Dir = checkout
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, output)
		}
	}
	git("init", "-q")
	git("add", "-A")
	git("commit", "-qm", "one")
	if err := os.Remove(filepath.Join(checkout, "gone.txt")); err != nil {
		t.Fatal(err)
	}
	write(checkout, map[string]string{"c.txt": "untracked", "node_modules/x/index.js": "installed", "debug.log": "ignored"})
	// A materialized copy holds the revision's files and nothing else, without .git.
	copied := filepath.Join(base, "copy")
	delete(tracked, "gone.txt")
	tracked["c.txt"] = "untracked"
	write(copied, tracked)
	list := filepath.Join(base, "files.json")
	if err := os.WriteFile(list, []byte(`["a.txt","src/b.go"]`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, listing := range []struct {
		repository Repository
		want       []string
	}{
		// The runner's list of the revision's own files, taken before any prepare step, is what Files lists in every
		// mode, with the declared build outputs.
		{Repository{Mode: "in-place", Root: checkout, Files: &FileList{File: list}}, []string{"a.txt", "src/b.go"}},
		{Repository{Mode: "materialized", Root: copied, Files: &FileList{File: list}, BuildOutputs: []string{"dist/out.js"}},
			[]string{"a.txt", "dist/out.js", "src/b.go"}},
		{Repository{Mode: "in-place", Root: checkout}, []string{".gitignore", "a.txt", "c.txt", "packages/app/package.json", "src/b.go"}},
		{Repository{Mode: "workspace", Root: checkout, Project: "packages/app"}, []string{"package.json"}},
		// A revision from before the project existed has none of its files.
		{Repository{Mode: "in-place", Root: checkout, Project: "packages/later"}, []string{}},
		{Repository{Mode: "materialized", Root: copied, Project: "packages/app"}, []string{"package.json"}},
		{Repository{Mode: "in-place", Root: checkout, Scope: []string{"src", "a.txt"}}, []string{"a.txt", "src/b.go"}},
		{Repository{Mode: "materialized", Root: copied}, []string{".gitignore", "a.txt", "c.txt", "packages/app/package.json", "src/b.go"}},
	} {
		request := &Request{Repository: listing.repository}
		if got, err := request.Files(); err != nil || !slices.Equal(got, listing.want) {
			t.Errorf("%+v: got %q (%v), want %q", listing.repository, got, err, listing.want)
		}
	}
}

func TestCanonicalJSONIsWhatEncodingJSONWrites(t *testing.T) {
	for _, check := range []struct {
		value any
		want  string
	}{
		{float32(0.1), "0.1"},
		{struct{ F float32 }{0.1}, `{"F":0.1}`},
		{[]any(nil), "null"},
		{map[string]any(nil), "null"},
		{map[string]any{"a": []any(nil), "b": []any{}}, `{"a":null,"b":[]}`},
	} {
		if got, err := CanonicalJSON(check.value); err != nil || string(got) != check.want {
			t.Errorf("%#v: got %s (%v), want %s", check.value, got, err, check.want)
		}
	}
	for _, number := range []json.Number{"NaN", "Infinity", "-Inf"} {
		if got, err := CanonicalJSON(number); err == nil {
			t.Errorf("%s is no JSON number, but gave %s", number, got)
		}
	}
	empty, _ := NewBasis(map[string]any{"input": []any{}})
	none, _ := NewBasis(map[string]any{"input": []any(nil)})
	if BasisDigest(empty) == BasisDigest(none) {
		t.Fatal("an empty list and null are different inputs")
	}
}

func TestNumbersKeepTheirPrecision(t *testing.T) {
	request, err := ReadRequest(strings.NewReader(`{"protocolVersion":0,"projection":{"id":"p","definition":` +
		`{"id":"p","inputs":{"big":9007199254740993}}},"repository":{"mode":"in-place","root":"/repo",` +
		`"revision":{"kind":"working-tree","ref":"WORKTREE","commit":"","dirty":true}},"capabilities":{"trusted":false,"network":false}}`))
	if err != nil {
		t.Fatal(err)
	}
	var inputs struct {
		Big int64 `json:"big"`
	}
	if err := request.DecodeInputs(&inputs); err != nil || inputs.Big != 9007199254740993 {
		t.Fatalf("inputs: %d (%v)", inputs.Big, err)
	}
	var read Extraction
	if err := json.Unmarshal([]byte(`{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"a","kind":"k","label":"A",`+
		`"data":{"n":9007199254740993}}],"relationships":[],"metadata":{"n":9007199254740993}}`), &read); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if _, err := Write(&out, read); err != nil {
		t.Fatal(err)
	}
	// Past JavaScript's safe-integer range, exact numbers the Engine holds.
	want := `{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"a","kind":"k","label":"A",` +
		`"data":{"n":{"exactNumber":"9007199254740993"}}}],"relationships":[],"metadata":{"n":{"exactNumber":"9007199254740993"}}}`
	if out.String() != want {
		t.Fatalf("got %s, want %s", out.String(), want)
	}
}

func TestPartsJoinRunsIntoALabel(t *testing.T) {
	label, format, parts := Parts(LabelPart{"GET", Text}, LabelPart{" ", Text}, LabelPart{"/users", Code}, LabelPart{"", Code})
	if label != "GET /users" || format != "" || len(parts) != 2 || parts[0] != (LabelPart{"GET ", Text}) || parts[1] != (LabelPart{"/users", Code}) {
		t.Errorf("got %q %q %v", label, format, parts)
	}
	label, format, parts = Parts(LabelPart{"Every ", Text}, LabelPart{"6 h", Text})
	if label != "Every 6 h" || format != Text || parts != nil {
		t.Errorf("got %q %q %v", label, format, parts)
	}
	if label, format, parts = Parts(); label != "" || format != "" || parts != nil {
		t.Errorf("got %q %q %v", label, format, parts)
	}
}

// An error says only its type, never its message: one could repeat what a program was given or wrote, or a secret.
func TestAnErrorSaysOnlyItsType(t *testing.T) {
	_, opened := os.Open(filepath.Join(t.TempDir(), "s3cr3t-file"))
	for err, want := range map[error]string{
		errors.New("Authorization: Bearer s3cr3t"):                        messageExtractorFailed,
		fmt.Errorf("Cannot read s3cr3t.yaml: %w", errors.New("the file")): messageExtractorFailed,
		fmt.Errorf("Cannot fetch s3cr3t: %w", opened):                     messageExtractorFailed + " with *fs.PathError",
		errors.Join(errors.New("s3cr3t"), errors.New("more")):             messageExtractorFailed,
	} {
		if got := failedOf(err).Summary; got != want {
			t.Errorf("reported %q for %v, want %q", got, err, want)
		}
	}
}

// With SummariesMessages an error's message is shared, but a failed program still says only how it ended.
func TestMessagesSummariesShareTheMessageButNeverAProgramsOutput(t *testing.T) {
	read := fmt.Errorf("Cannot read the schema: %w", errors.New("the file is empty"))
	if got := failedWith(read, SummariesMessages).Summary; got != "Cannot read the schema: the file is empty" {
		t.Errorf("reported %q", got)
	}
	command := exec.Command(os.Args[0], "-test.run=^TestAProgramThatFails$")
	command.Env = append(os.Environ(), exitsThree+"=1")
	_, exited := command.Output()
	if got := failedWith(fmt.Errorf("Cannot fetch the packages: %w", exited), SummariesMessages).Summary; got != "Cannot fetch the packages: A command exited with exit code 3" {
		t.Errorf("reported %q", got)
	}
}

func TestAFailureAfterResultLeavesStdoutAlone(t *testing.T) {
	resultOnce.Lock()
	resultWritten = true
	resultOnce.Unlock()
	defer func() { resultWritten = false }()
	var stdout bytes.Buffer
	reportFailure(&stdout, errors.New("after the extraction"), nil, SummariesSDK)
	if stdout.Len() != 0 {
		t.Fatalf("stdout gained %s", stdout.String())
	}
}

// panicking is an error whose Error method panics.
type panicking struct{}

func (panicking) Error() string { panic("no message") }

func TestAnErrorThatCannotSayWhatItIsStillHasASummary(t *testing.T) {
	if got, want := failedOf(panicking{}).Summary, messageExtractorFailed+" with extractor.panicking"; got != want {
		t.Fatalf("summary %q, want %q", got, want)
	}
}

// exitsThree is set in the environment of this test binary when a test runs it as a program that fails.
const exitsThree = "PROJECTIONS_TEST_EXITS_THREE"

// TestAProgramThatFails is that program when exitsThree is set: it writes a token to stderr and exits with status 3.
func TestAProgramThatFails(t *testing.T) {
	if os.Getenv(exitsThree) != "1" {
		t.Skip("run as a program by TestAnErrorHoldingAFailedProgramSaysOnlyHowItExited")
	}
	fmt.Fprintln(os.Stderr, "Authorization: Bearer s3cr3t")
	os.Exit(3)
}

// Any other message in an error holding a failed program could repeat what it was given or wrote.
func TestAnErrorHoldingAFailedProgramSaysOnlyHowItExited(t *testing.T) {
	command := exec.Command(os.Args[0], "-test.run=^TestAProgramThatFails$")
	command.Env = append(os.Environ(), exitsThree+"=1")
	_, err := command.Output()
	var exited *exec.ExitError
	if !errors.As(err, &exited) {
		t.Fatalf("the program didn't fail: %v", err)
	}
	wrapped := fmt.Errorf("Cannot fetch: %s: %w", exited.Stderr, err)
	if failed := failedOf(wrapped); failed.Summary != "A command exited with exit code 3" {
		t.Errorf("reported %q", failed.Summary)
	}
}

// A program that never started says only that a command failed: exec's error repeats the command it was given.
func TestAProgramThatNeverStartedSaysOnlyThatACommandFailed(t *testing.T) {
	err := exec.Command("TOKEN=s3cr3t-missing missing-tool").Run()
	if failed := failedOf(fmt.Errorf("Cannot fetch: %w", err)); failed.Summary != commandFailed {
		t.Errorf("reported %q for %v", failed.Summary, err)
	}
	// One whose path couldn't start says only its type.
	missing := exec.Command(filepath.Join(t.TempDir(), "TOKEN=s3cr3t-missing tool")).Run()
	if failed := failedOf(fmt.Errorf("Cannot fetch: %w", missing)); strings.Contains(failed.Summary, "s3cr3t") {
		t.Errorf("reported %q for %v", failed.Summary, missing)
	}
}

// cyclic is an error that is its own cause.
type cyclic struct{}

func (cyclic) Error() string { return "cyclic" }

func (c cyclic) Unwrap() error { return c }

// failing is an error that supplies a *Failed through its As method, as errors.As finds one.
type failing struct{ failed *Failed }

func (failing) Error() string { return "it failed" }

func (f failing) As(target any) bool {
	if failed, ok := target.(**Failed); ok {
		*failed = f.failed
		return true
	}
	return false
}

// A failure is found as errors.As finds it: through As methods, and depth first.
func TestAFailureIsFoundAsErrorsAsFindsIt(t *testing.T) {
	if got := failedOf(failing{Fail("Cannot load the schema", nil).(*Failed)}).Summary; got != "Cannot load the schema" {
		t.Errorf("reported %q through As", got)
	}
	if got := failedOf(cyclic{}).Summary; !strings.HasPrefix(got, messageExtractorFailed) {
		t.Errorf("reported %q for an error that is its own cause", got)
	}
	joined := errors.Join(fmt.Errorf("wrapped: %w", Fail("first", nil)), Fail("second", nil))
	if got := failedOf(joined).Summary; got != "first" {
		t.Errorf("reported %q, not the first branch's", got)
	}
}

// A typed nil *Failed is no failure: the report still has a summary, the shared words.
func TestAnErrorHoldingANilFailureHasTheSharedSummary(t *testing.T) {
	var none *Failed
	// One after it in errors.Join is still found.
	joined := errors.Join(error(none), Fail("Cannot load the schema", nil))
	if failed := failedOf(joined); failed.Summary != "Cannot load the schema" {
		t.Errorf("reported %+v for the joined failure", failed)
	}
	for _, err := range []error{none, fmt.Errorf("Cannot fetch: %w", error(none))} {
		failed := failedOf(err)
		if failed == nil || failed.Summary == "" {
			t.Errorf("reported %+v for %#v", failed, err)
		}
	}
}

func TestNormalizeNamesBothItemsThatShareAnID(t *testing.T) {
	// A duplicate ID names both items, so a reader can find the two declarations: by label, or a relationship's
	// endpoints, and where their first evidence is.
	_, err := Normalize(Extraction{
		Schema: "graph/v0",
		Entities: []Entity{{ID: "a", Kind: "k", Label: "A",
			Evidence: []Evidence{{Kind: "source", Source: "src/a.ts", Location: &Location{Line: 3}}}}},
		Relationships: []Relationship{{ID: "a", Kind: "k", From: "a", To: "a"}},
	})
	want := "Two items have the id \"a\": \"A\" (src/a.ts:3) and \"a\" \u2192 \"a\"; entities and relationships share one set of IDs"
	if err == nil || err.Error() != want {
		t.Fatalf("got %v, want %q", err, want)
	}
}
