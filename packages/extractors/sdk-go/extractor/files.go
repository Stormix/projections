package extractor

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

// Files is the project's files in the examined revision: project-relative, /-separated and in byte order, only
// those in Repository.Scope when it declares one. They are the revision's own files, what Git lists for it (a
// commit's tree; in the working tree, tracked files and untracked ones it doesn't ignore), and the build output the
// definition declares (Repository.BuildOutputs), even where Git ignores it. The runner lists them before any prepare
// step runs (Repository.Files), so they are the same in every workspace mode, and installed dependencies and
// generated files are never among them, though they stay on disk to read by path. Without the runner's list, a
// checkout is listed as Git lists it and a copy (materialized, which has no .git) whole. List the revision's files
// with this rather than walking the root or running git ls-files yourself, which fails in a copy. A commit the runner
// gives as Git objects (Repository.Mode `git-objects`), with nothing on disk, is listed from its tree, and
// [Request.ReadBytes] and [Request.ReadText] read its files from the same objects.
func (r *Request) Files() ([]string, error) {
	// Listed from the repository's root, so a revision from before a nested project existed has no files in it.
	names, err := r.revisionNames()
	if err != nil {
		return nil, err
	}
	prefix := ""
	if project := r.Project(); project != "" {
		prefix = project + "/"
	}
	scope := r.Repository.Scope
	inScope := func(path string) bool {
		if scope == nil {
			return true
		}
		for _, entry := range scope {
			if path == entry || strings.HasPrefix(path, entry+"/") {
				return true
			}
		}
		return false
	}
	files := []string{}
	for _, name := range names {
		if strings.HasPrefix(name, prefix) && inScope(name) {
			files = append(files, name[len(prefix):])
		}
	}
	slices.Sort(files)
	return slices.Compact(files), nil
}

// listedBefore is the revision's own files the runner listed in file: a JSON array of paths.
func listedBefore(file string) ([]string, error) {
	text, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	var names []string
	if err := json.Unmarshal(text, &names); err != nil {
		return nil, errors.New(say(messageFileListNotPaths, "file", file))
	}
	return names, nil
}

// walk is the files and symlinks under directory, /-separated and relative to it, without following symlinked
// directories.
func walk(directory string) ([]string, error) {
	var names []string
	err := filepath.WalkDir(directory, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type().IsRegular() || entry.Type()&fs.ModeSymlink != 0 {
			relative, err := filepath.Rel(directory, path)
			if err != nil {
				return err
			}
			names = append(names, filepath.ToSlash(relative))
		}
		return nil
	})
	return names, err
}

// listed is what Git lists in the checkout directory, relative to it: tracked files and untracked ones it doesn't
// ignore.
func listed(directory string) ([]string, error) {
	command := exec.Command("git", "-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard")
	command.Dir = directory
	var stderr bytes.Buffer
	command.Stderr = &stderr
	output, err := command.Output()
	if err != nil {
		if message := strings.TrimSpace(stderr.String()); message != "" {
			return nil, &gitError{message: message, err: err}
		}
		return nil, err
	}
	var names []string
	// A tracked file deleted from the working tree is listed too, and a nested repository as name/.
	for _, name := range strings.Split(string(output), "\x00") {
		if name == "" || strings.HasSuffix(name, "/") {
			continue
		}
		info, err := os.Lstat(filepath.Join(directory, filepath.FromSlash(name)))
		if err == nil && (info.Mode().IsRegular() || info.Mode()&fs.ModeSymlink != 0) {
			names = append(names, name)
		}
	}
	return names, nil
}

type gitError struct {
	message string
	err     error
}

func (e *gitError) Error() string { return "git ls-files: " + e.message }
func (e *gitError) Unwrap() error { return e.err }
