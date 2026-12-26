package goorm_test

// What the tests share: running a composition over a directory as the built-in's program does, and reading what it
// wrote.

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/goorm"
)

// fixtures are the built-in's fixtures and goldens, beside the crate that runs this program as the built-in.
var fixtures = filepath.Join("..", "..", "go-orm-schema", "tests", "fixtures")

// writeFiles writes each file, path and text, below root.
func writeFiles(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for path, text := range files {
		path = filepath.Join(root, filepath.FromSlash(path))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// copyFixture copies the fixture below testdata to a scratch directory, and is the copy.
func copyFixture(t *testing.T, fixture string) string {
	t.Helper()
	root := t.TempDir()
	if err := os.CopyFS(root, os.DirFS(filepath.Join(fixtures, filepath.FromSlash(fixture)))); err != nil {
		t.Fatal(err)
	}
	return root
}

// request is the extractor request for root, a copy of a revision, and a definition with inputs.
func request(t *testing.T, root string, inputs map[string]any) *extractor.Request {
	t.Helper()
	text, err := json.Marshal(map[string]any{
		"protocolVersion": 0,
		"projection":      map[string]any{"id": "schema", "definition": map[string]any{"id": "schema", "extractor": goorm.Extractor, "inputs": inputs}},
		"repository": map[string]any{"mode": "materialized", "root": root,
			"revision": map[string]any{"kind": "commit", "ref": "HEAD", "commit": strings.Repeat("0", 40), "dirty": false}},
		"capabilities": map[string]any{"trusted": false, "network": false},
	})
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := extractor.ReadRequest(bytes.NewReader(text))
	if err != nil {
		t.Fatal(err)
	}
	return parsed
}

// run is the extraction compose makes of root for a definition with inputs, as the program writes it (items in the
// Engine's order), the diagnostics it wrote, and its failure.
func run(t *testing.T, root string, inputs map[string]any, compose func(goorm.Options) goorm.Pipeline) (map[string]any, string, error) {
	t.Helper()
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	stderr := os.Stderr
	os.Stderr = write
	r := request(t, root, inputs)
	extraction, err := goorm.Extract(r, compose)
	if err == nil {
		extraction, err = r.Finish(extraction)
	}
	var written bytes.Buffer
	if err == nil {
		_, err = extractor.Write(&written, extraction)
	}
	os.Stderr = stderr
	write.Close()
	diagnostics, _ := io.ReadAll(read)
	if err != nil {
		return nil, string(diagnostics), err
	}
	return decode(t, written.Bytes()), string(diagnostics), nil
}

// extract is the default composition's extraction of root for a definition with inputs.
func extract(t *testing.T, root string, inputs map[string]any) map[string]any {
	t.Helper()
	extraction, _, err := run(t, root, inputs, goorm.Default)
	if err != nil {
		t.Fatal(err)
	}
	return extraction
}

func decode(t *testing.T, text []byte) map[string]any {
	t.Helper()
	decoder := json.NewDecoder(bytes.NewReader(text))
	decoder.UseNumber()
	var value map[string]any
	if err := decoder.Decode(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

// items are an extraction's entities or relationships.
func items(extraction map[string]any, kind string) []map[string]any {
	var found []map[string]any
	for _, item := range extraction[kind].([]any) {
		found = append(found, item.(map[string]any))
	}
	return found
}

// entity is the extraction's entity id.
func entity(t *testing.T, extraction map[string]any, id string) map[string]any {
	t.Helper()
	for _, item := range items(extraction, "entities") {
		if item["id"] == id {
			return item
		}
	}
	t.Fatalf("no entity %s", id)
	return nil
}

// data is an item's data.
func data(item map[string]any) map[string]any {
	found, _ := item["data"].(map[string]any)
	return found
}

// labels are the labels of the extraction's entities of kind, sorted.
func labels(extraction map[string]any, kind string) []string {
	found := []string{}
	for _, item := range items(extraction, "entities") {
		if item["kind"] == kind {
			found = append(found, item["label"].(string))
		}
	}
	slices.Sort(found)
	return found
}

// canonical is value as canonical JSON, for comparing two extractions whole.
func canonical(t *testing.T, value any) string {
	t.Helper()
	text, err := extractor.CanonicalJSON(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}
