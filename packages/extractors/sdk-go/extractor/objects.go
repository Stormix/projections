package extractor

// The examined revision read from Git's object store, with nothing on disk (Repository.Mode `git-objects`): its tree
// listed with `git ls-tree` and its blobs read, on demand, with one `git cat-file --batch`, as the Rust SDK reads them
// (packages/extractors/sdk/src/source.rs) and the Python SDK does.

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"
)

// gitObjectsMode is the Repository.Mode in which the runner gives the revision as Git objects, with nothing on disk.
const gitObjectsMode = "git-objects"

// symlinkMode is a symbolic link's mode in a Git tree: listed, as Git lists it, but never read.
const symlinkMode = "120000"

// fileModes are the tree entries that are files: regular files, executables and symbolic links. A submodule's gitlink,
// or any other special entry, isn't one.
var fileModes = []string{"100644", "100755", symlinkMode}

// minObjectIDDigits is the fewest hexadecimal digits a full Git object ID has (SHA-1's; SHA-256's has more).
const minObjectIDDigits = 40

// gitObjects is a commit's tree in a Git directory: each file's mode and blob, listed when opened, and blobs read on
// demand by one `git cat-file --batch`, one read at a time.
type gitObjects struct {
	directory string
	tree      string
	entries   map[string]treeEntry
	lock      sync.Mutex
	batch     *catFile
}

type treeEntry struct {
	mode string
	blob string
}

// catFile is a running `git cat-file --batch`: what it reads object IDs from, and what it writes them to.
type catFile struct {
	command *exec.Cmd
	input   io.WriteCloser
	output  *bufio.Reader
}

// gitCommand is git with arguments, configured as the runner configures it: no system or global configuration, hooks,
// pager, filesystem monitor, replacement objects, optional locks, prompts or fetching of missing objects.
func gitCommand(directory string, arguments ...string) *exec.Cmd {
	noConfiguration := "/dev/null"
	if runtime.GOOS == "windows" {
		noConfiguration = "NUL"
	}
	argv := append([]string{"--git-dir", directory, "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"}, arguments...)
	command := exec.Command("git", argv...)
	command.Env = append(os.Environ(),
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_GLOBAL="+noConfiguration,
		"GIT_NO_REPLACE_OBJECTS=1",
		"GIT_OPTIONAL_LOCKS=0",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_NO_LAZY_FETCH=1",
	)
	return command
}

// openGitObjects lists the tree tree in the Git directory directory.
func openGitObjects(directory, tree string) (*gitObjects, error) {
	if directory == "" {
		return nil, errors.New("A git-objects request names no repository.git.directory")
	}
	if len(tree) < minObjectIDDigits || strings.Trim(strings.ToLower(tree), "0123456789abcdef") != "" {
		return nil, errors.New("repository.git.tree must be a Git object ID")
	}
	command := gitCommand(directory, "ls-tree", "-r", "-z", "--full-tree", tree)
	var stderr bytes.Buffer
	command.Stderr = &stderr
	listing, err := command.Output()
	if err != nil {
		var exited *exec.ExitError
		if !errors.As(err, &exited) {
			return nil, fmt.Errorf("Could not start git, which reading the revision needs: %w", err)
		}
		// What Git wrote is the run's log, never the failure the extractor reports.
		os.Stderr.Write(stderr.Bytes())
		return nil, fmt.Errorf("git exited with exit code %d", exited.ExitCode())
	}
	if !utf8.Valid(listing) {
		return nil, errors.New("Git tree paths are not UTF-8")
	}
	entries := map[string]treeEntry{}
	for _, line := range strings.Split(string(listing), "\x00") {
		if line == "" {
			continue
		}
		record, name, ok := strings.Cut(line, "\t")
		parts := strings.Fields(record)
		if !ok || len(parts) != 3 {
			return nil, errors.New("Invalid Git tree entry")
		}
		mode, kind, blob := parts[0], parts[1], parts[2]
		if kind != "blob" || !slices.Contains(fileModes, mode) || (runtime.GOOS == "windows" && windowsCantName(name)) {
			continue
		}
		entries[name] = treeEntry{mode: mode, blob: blob}
	}
	objects := &gitObjects{directory: directory, tree: tree, entries: entries}
	// Ended when the reader goes, so readers of many revisions don't keep their processes.
	runtime.SetFinalizer(objects, (*gitObjects).stop)
	return objects, nil
}

// files is the tree's files, repository-relative, in byte order.
func (g *gitObjects) files() []string {
	names := make([]string, 0, len(g.entries))
	for name := range g.entries {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// read is the bytes of the regular file relative (repository-relative), at most limit; a symbolic link is refused, as
// reads never follow one.
func (g *gitObjects) read(relative string, limit int) ([]byte, error) {
	entry, ok := g.entries[relative]
	if !ok {
		return nil, fmt.Errorf("Cannot open extractor input %s", relative)
	}
	if entry.mode == symlinkMode {
		return nil, fmt.Errorf("Not a regular file: %s", relative)
	}
	data, err := g.blob(entry.blob, limit)
	if err != nil {
		return nil, fmt.Errorf("Cannot read extractor input %s: %w", relative, err)
	}
	return data, nil
}

// blob is the blob blob, from the `git cat-file --batch` this reader keeps running.
func (g *gitObjects) blob(blob string, limit int) ([]byte, error) {
	g.lock.Lock()
	defer g.lock.Unlock()
	batch, err := g.started()
	if err != nil {
		return nil, err
	}
	if _, err := io.WriteString(batch.input, blob+"\n"); err != nil {
		return nil, err
	}
	header, err := batch.output.ReadString('\n')
	if err != nil {
		return nil, fmt.Errorf("Git object %s is missing from the tree %s", blob, g.tree)
	}
	fields := strings.Fields(header)
	if len(fields) != 3 || fields[0] != blob || fields[1] != "blob" {
		return nil, fmt.Errorf("Git object %s is missing from the tree %s", blob, g.tree)
	}
	size, err := strconv.Atoi(fields[2])
	if err != nil {
		return nil, fmt.Errorf("Git object %s is missing from the tree %s", blob, g.tree)
	}
	if size > limit {
		// Consumed, so the next read stays in step.
		_, _ = io.CopyN(io.Discard, batch.output, int64(size)+1)
		return nil, fmt.Errorf("exceeds %d bytes", limit)
	}
	data := make([]byte, size+1)
	if _, err := io.ReadFull(batch.output, data); err != nil || data[size] != '\n' {
		return nil, fmt.Errorf("Truncated Git object %s", blob)
	}
	return data[:size], nil
}

// started is the `git cat-file --batch` that reads blob IDs from its standard input, started when first needed.
func (g *gitObjects) started() (*catFile, error) {
	if g.batch != nil {
		return g.batch, nil
	}
	command := gitCommand(g.directory, "cat-file", "--batch")
	input, err := command.StdinPipe()
	if err != nil {
		return nil, err
	}
	output, err := command.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := command.Start(); err != nil {
		return nil, fmt.Errorf("Could not start git, which reading the revision needs: %w", err)
	}
	g.batch = &catFile{command: command, input: input, output: bufio.NewReader(output)}
	return g.batch, nil
}

// stop ends the `git cat-file --batch`, if one runs.
func (g *gitObjects) stop() {
	if g.batch == nil {
		return
	}
	_ = g.batch.input.Close()
	_ = g.batch.command.Process.Kill()
	_ = g.batch.command.Wait()
	g.batch = nil
}
