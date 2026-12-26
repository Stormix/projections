//go:build unix

package extractor_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestAFIFOInAFilesPlaceIsRefusedNotWaitedOn(t *testing.T) {
	root := t.TempDir()
	if err := syscall.Mkfifo(filepath.Join(root, "pipe.go"), 0o644); err != nil {
		t.Skip("FIFOs unavailable:", err)
	}
	listing := filepath.Join(t.TempDir(), "files.json")
	text, _ := json.Marshal([]string{"pipe.go"})
	if err := os.WriteFile(listing, text, 0o644); err != nil {
		t.Fatal(err)
	}
	request := readRequest(t, map[string]any{"mode": "in-place", "root": root, "files": map[string]any{"file": listing}})
	_, err := request.ReadBytes("pipe.go", 1024)
	refused(t, err, "Not a regular file")
}
