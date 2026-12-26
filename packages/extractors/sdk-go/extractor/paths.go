package extractor

// Paths in the examined revision: repository-relative paths that never leave the repository, and files read without
// following a symlink, as the Rust SDK's `paths` and the Python SDK's `_paths` do.

import (
	"fmt"
	"io"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// segmentSeparator is whether c separates a path's segments: `\` only on Windows; elsewhere it is a character of a
// file's name, as Git and the file system treat it.
func segmentSeparator(c rune) bool {
	return c == '/' || (runtime.GOOS == "windows" && c == '\\')
}

// leavesAtOnce is whether path holds a NUL or starts at a root, or on Windows holds a `:` anywhere: a drive, or an
// alternate data stream.
func leavesAtOnce(path string) bool {
	return strings.ContainsRune(path, 0) || (path != "" && segmentSeparator(rune(path[0]))) ||
		(runtime.GOOS == "windows" && strings.ContainsRune(path, ':'))
}

// repositoryPath is relative, a path in the project project (repository-relative, "" for the repository's root), as a
// repository-relative `/`-separated path, joined lexically: `.` and empty segments drop, and each `..` climbs one
// directory, out of the project if it must, but never out of the repository.
func repositoryPath(project, relative string) (string, error) {
	outside := fmt.Errorf("Path must stay within the repository: %s", relative)
	if leavesAtOnce(project) || leavesAtOnce(relative) {
		return "", outside
	}
	var parts []string
	for _, part := range append(strings.FieldsFunc(project, segmentSeparator), strings.FieldsFunc(relative, segmentSeparator)...) {
		switch part {
		case ".":
		case "..":
			if len(parts) == 0 {
				return "", outside
			}
			parts = parts[:len(parts)-1]
		default:
			parts = append(parts, part)
		}
	}
	return strings.Join(parts, "/"), nil
}

// inDeclaredScope is whether normalized, or a directory holding it, is one of scope's entries (each repository-relative
// and `/`-separated).
func inDeclaredScope(scope []string, normalized string) bool {
	entries := map[string]bool{}
	for _, entry := range scope {
		if path, err := repositoryPath("", entry); err == nil {
			entries[path] = true
		}
	}
	parts := strings.Split(normalized, "/")
	for end := 1; end <= len(parts); end++ {
		if entries[strings.Join(parts[:end], "/")] {
			return true
		}
	}
	return false
}

// beneath checks that normalized (repository-relative) names a file under root reached through directories alone:
// every parent is a directory, none is a symlink, and the path itself exists and isn't one. given is the path as the
// extractor gave it, which its errors name.
func beneath(root, normalized, given string) error {
	segments := strings.Split(normalized, "/")
	if normalized == "" {
		return fmt.Errorf("Cannot access extractor input %s", given)
	}
	cursor := root
	for index, segment := range segments {
		cursor = filepath.Join(cursor, segment)
		info, err := os.Lstat(cursor)
		if err != nil {
			return fmt.Errorf("Cannot access extractor input %s", given)
		}
		if info.Mode()&fs.ModeSymlink != 0 || reparsePoint(info) {
			return fmt.Errorf("Extractor input may not traverse symlinks: %s", given)
		}
		if index+1 < len(segments) && !info.IsDir() {
			return fmt.Errorf("Extractor input parent must be a directory: %s", given)
		}
	}
	return nil
}

// reparsePoint is whether info, as Lstat saw it, is a Windows reparse point Go doesn't call a symlink, such as a
// junction: it reaches another directory as a symlink does.
func reparsePoint(info fs.FileInfo) bool {
	return runtime.GOOS == "windows" && info.Mode()&fs.ModeIrregular != 0
}

// readBeneath is the bytes of the regular file normalized (repository-relative) under root, at most max, opened within
// root. Then the path is checked again, through directories alone, and must still name the very file opened, so a
// symlink swapped in at any component while it was opened is refused, never followed: the standard library opens no
// path component without following it on every platform.
func readBeneath(root, normalized, given string, max int) ([]byte, error) {
	path := filepath.Join(root, filepath.FromSlash(normalized))
	within, err := os.OpenRoot(root)
	if err != nil {
		return nil, fmt.Errorf("Cannot open %s: %w", path, err)
	}
	defer within.Close()
	// Never waiting on a FIFO swapped in for the file: it is refused as no regular file below.
	file, err := within.OpenFile(filepath.FromSlash(normalized), os.O_RDONLY|nonblocking, 0)
	if err != nil {
		return nil, fmt.Errorf("Cannot open %s: %w", path, err)
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, fmt.Errorf("Not a regular file: %s", path)
	}
	if err := beneath(root, normalized, given); err != nil {
		return nil, err
	}
	if named, err := os.Lstat(path); err != nil || !os.SameFile(info, named) {
		return nil, fmt.Errorf("Extractor input may not traverse symlinks: %s", given)
	}
	if info.Size() > int64(max) {
		return nil, fmt.Errorf("%s exceeds %d bytes", path, max)
	}
	// Read to the end, a byte past the bound at most: the file may grow while it is read.
	bound := int64(max)
	if bound < math.MaxInt64 {
		bound++
	}
	data, err := io.ReadAll(io.LimitReader(file, bound))
	if err != nil {
		return nil, fmt.Errorf("Cannot read %s: %w", path, err)
	}
	if len(data) > max {
		return nil, fmt.Errorf("%s exceeded %d bytes while reading", path, max)
	}
	return data, nil
}
