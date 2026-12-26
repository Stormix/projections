package extractor_test

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// readRequest is the request for a revision whose repository is described by repository.
func readRequest(t *testing.T, repository map[string]any) *extractor.Request {
	t.Helper()
	repository["revision"] = map[string]any{"kind": "commit", "ref": "HEAD", "commit": strings.Repeat("0", 40), "dirty": false}
	text, err := json.Marshal(map[string]any{
		"protocolVersion": 0,
		"projection":      map[string]any{"id": "x", "definition": map[string]any{"id": "x"}},
		"repository":      repository,
		"capabilities":    map[string]any{"trusted": false, "network": false},
	})
	if err != nil {
		t.Fatal(err)
	}
	request, err := extractor.ReadRequest(bytes.NewReader(text))
	if err != nil {
		t.Fatal(err)
	}
	return request
}

// git runs git in directory, without the user's configuration, and is what it wrote.
func git(t *testing.T, directory string, arguments ...string) string {
	t.Helper()
	command := exec.Command("git", arguments...)
	command.Dir = directory
	command.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull,
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com")
	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", arguments, err, output)
	}
	return strings.TrimSpace(string(output))
}

// write writes each file, path and text, below root.
func write(t *testing.T, root string, files map[string]string) {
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

func refused(t *testing.T, err error, part string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), part) {
		t.Errorf("expected an error saying %q, got %v", part, err)
	}
}

func TestReadsAreTheRevisionsOwnFilesNeverThroughASymlink(t *testing.T) {
	root := t.TempDir()
	write(t, root, map[string]string{"app/models.go": "package models\n", "app/big.txt": "0123456789", "other/x.go": "package x\n"})
	if err := os.Symlink(filepath.Join(root, "other"), filepath.Join(root, "app", "linked")); err != nil {
		t.Skip("symlinks unavailable:", err)
	}
	request := readRequest(t, map[string]any{"mode": "materialized", "root": root, "project": "app", "scope": []string{"app"}})
	if text, err := request.ReadText("models.go"); err != nil || text != "package models\n" {
		t.Errorf("%q, %v", text, err)
	}
	if text, err := request.ReadText("./sub/../models.go"); err != nil || text != "package models\n" {
		t.Errorf("a path is joined lexically: %q, %v", text, err)
	}
	_, err := request.ReadBytes("linked/x.go", 1024)
	refused(t, err, "may not traverse symlinks")
	_, err = request.ReadBytes("../other/x.go", 1024)
	refused(t, err, "outside its declared scope")
	_, err = request.ReadBytes("../../etc/passwd", 1024)
	refused(t, err, "Path must stay within the repository")
	_, err = request.ReadBytes("missing.go", 1024)
	refused(t, err, "Cannot access extractor input")
	_, err = request.ReadBytes("big.txt", 9)
	refused(t, err, "exceeds 9 bytes")
}

func TestACommitGivenAsGitObjectsIsReadFromItsTree(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	repository := t.TempDir()
	git(t, repository, "init", "-q")
	write(t, repository, map[string]string{"app/models.go": "package models\n", "app/big.txt": "0123456789", "README.md": "# Shop\n"})
	symlinked := os.Symlink("models.go", filepath.Join(repository, "app", "alias.go")) == nil
	git(t, repository, "add", "-A")
	// A submodule's gitlink, which isn't a file.
	git(t, repository, "update-index", "--add", "--cacheinfo", "160000,"+strings.Repeat("1", 40)+",app/vendor")
	git(t, repository, "commit", "-q", "-m", "shop")
	tree := git(t, repository, "rev-parse", "HEAD^{tree}")
	// The working tree is gone: the reads come from the objects alone.
	for _, name := range []string{"app", "README.md"} {
		if err := os.RemoveAll(filepath.Join(repository, name)); err != nil {
			t.Fatal(err)
		}
	}
	request := readRequest(t, map[string]any{"mode": "git-objects", "project": "app",
		"git": map[string]any{"directory": filepath.Join(repository, ".git"), "tree": tree}})
	files, err := request.Files()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"big.txt", "models.go"}
	if symlinked {
		want = []string{"alias.go", "big.txt", "models.go"}
	}
	if !reflect.DeepEqual(files, want) {
		t.Errorf("files %v, not %v", files, want)
	}
	if text, err := request.ReadText("models.go"); err != nil || text != "package models\n" {
		t.Errorf("%q, %v", text, err)
	}
	if text, err := request.ReadText("../README.md"); err != nil || text != "# Shop\n" {
		t.Errorf("a file outside the project, in the repository: %q, %v", text, err)
	}
	_, err = request.ReadBytes("big.txt", 9)
	refused(t, err, "exceeds 9 bytes")
	// The read past the limit is consumed, so the next one stays in step.
	if data, err := request.ReadBytes("big.txt", 10); err != nil || string(data) != "0123456789" {
		t.Errorf("%q, %v", data, err)
	}
	if symlinked {
		_, err = request.ReadBytes("alias.go", 1024)
		refused(t, err, "Not a regular file")
	}
	_, err = request.ReadBytes("vendor", 1024)
	refused(t, err, "is not a file of the examined revision")
	_, err = request.ReadBytes("missing.go", 1024)
	refused(t, err, "is not a file of the examined revision")
}

func TestReadsFromSeveralGoroutinesShareOneListing(t *testing.T) {
	root := t.TempDir()
	write(t, root, map[string]string{"a.go": "package a\n", "b.go": "package b\n"})
	request := readRequest(t, map[string]any{"mode": "materialized", "root": root})
	var group sync.WaitGroup
	for range 8 {
		group.Add(1)
		go func() {
			defer group.Done()
			for _, name := range []string{"a.go", "b.go"} {
				if _, err := request.ReadText(name); err != nil {
					t.Error(err)
				}
			}
		}()
	}
	group.Wait()
}

func TestATreeWhosePathsArentUTF8IsRefused(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	repository := t.TempDir()
	git(t, repository, "init", "-q")
	command := exec.Command("git", "hash-object", "-w", "--stdin")
	command.Dir = repository
	command.Stdin = strings.NewReader("package x\n")
	blob, err := command.Output()
	if err != nil {
		t.Fatal(err)
	}
	// The name goes to Git as raw bytes on stdin: an argument would reach it as UTF-16 on Windows, its byte replaced.
	mktree := exec.Command("git", "mktree")
	mktree.Dir = repository
	mktree.Stdin = strings.NewReader("100644 blob " + strings.TrimSpace(string(blob)) + "\tx\xff.go\n")
	written, err := mktree.Output()
	if err != nil {
		t.Fatal(err)
	}
	tree := strings.TrimSpace(string(written))
	request := readRequest(t, map[string]any{"mode": "git-objects",
		"git": map[string]any{"directory": filepath.Join(repository, ".git"), "tree": tree}})
	_, err = request.Files()
	refused(t, err, "Git tree paths are not UTF-8")
}

func TestTheLargestLimitReadsTheWholeFile(t *testing.T) {
	root := t.TempDir()
	write(t, root, map[string]string{"a.txt": "abc"})
	request := readRequest(t, map[string]any{"mode": "materialized", "root": root})
	if data, err := request.ReadBytes("a.txt", math.MaxInt); err != nil || string(data) != "abc" {
		t.Errorf("%q, %v", data, err)
	}
}

func TestGoroutinesReadingAGitObjectsCommitAtOnceEachGetTheirWholeFile(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	repository := t.TempDir()
	git(t, repository, "init", "-q")
	// Larger than a pipe's buffer, so interleaved reads of the one `cat-file` stream would tear or deadlock.
	contents := map[string]string{}
	for _, name := range []string{"a.txt", "b.txt", "c.txt"} {
		contents[name] = strings.Repeat(name[:1], 200*1024)
	}
	write(t, repository, contents)
	git(t, repository, "add", "-A")
	tree := git(t, repository, "write-tree")
	request := readRequest(t, map[string]any{"mode": "git-objects",
		"git": map[string]any{"directory": filepath.Join(repository, ".git"), "tree": tree}})
	var group sync.WaitGroup
	for range 8 {
		group.Add(1)
		go func() {
			defer group.Done()
			for name, want := range contents {
				if got, err := request.ReadText(name); err != nil || got != want {
					t.Errorf("%s: %d bytes, %v", name, len(got), err)
				}
			}
		}()
	}
	group.Wait()
}
