package extractor

// Reading a file of the examined revision: never through a symlink, only within the declared scope and only when it is
// one of the revision's own files, from the directory the runner gives or from Git's objects, as every SDK reads one.

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"unicode/utf8"
)

// maxReadBytes is the most [Request.ReadText] reads: 32 MiB, as the Rust, Python and C# SDKs read.
const maxReadBytes = 32 * 1024 * 1024

// objectsLock is held while a request opens its Git objects, so goroutines asking at once share one reader.
var objectsLock sync.Mutex

// revisionLock is held while a request lists the revision's own files for its reads, and while a read looks the list up,
// so goroutines reading at once list it once and see it whole.
var revisionLock sync.Mutex

// ReadBytes is the bytes of relative, a file of the revision (a path in the project, `/`-separated), at most max. It is
// never read through a symlink, and only when it is one of the revision's own files ([Request.Files], with the build
// outputs the definition declares): within the declared scope, and among its files (a file Git ignores in a checkout
// isn't one). A commit the runner gives as Git objects (Repository.Mode `git-objects`), with nothing on disk, is read
// from those objects, where a symbolic link is listed but never read and a submodule isn't a file. The error says why a
// path is refused, or why the file can't be read, such as holding more than max bytes.
func (r *Request) ReadBytes(relative string, max int) ([]byte, error) {
	normalized, err := repositoryPath(r.Project(), relative)
	if err != nil {
		return nil, err
	}
	if scope := r.Repository.Scope; scope != nil && !inDeclaredScope(scope, normalized) {
		return nil, fmt.Errorf("The extractor read %s, outside its declared scope (%s); declare it in the definition's scope",
			normalized, strings.Join(scope, ", "))
	}
	objects := r.Repository.Mode == gitObjectsMode
	var root string
	if !objects {
		if root, err = r.RepositoryRoot(); err != nil {
			return nil, err
		}
		// A symlink is refused before the listing is read, so the refusal says why; Git objects refuse one when read.
		if err := beneath(root, normalized, relative); err != nil {
			return nil, err
		}
	}
	revision, err := r.revisionFiles()
	if err != nil {
		return nil, err
	}
	if !revision[normalized] {
		return nil, fmt.Errorf("%s is not a file of the examined revision (it doesn't exist, or Git ignores it)", normalized)
	}
	if objects {
		reader, err := r.gitObjects()
		if err != nil {
			return nil, err
		}
		return reader.read(normalized, max)
	}
	return readBeneath(root, normalized, relative, max)
}

// ReadText is relative, a UTF-8 file of the revision (a path in the project, at most 32 MiB), read as
// [Request.ReadBytes] reads it. A leading byte order mark is kept; a file that isn't UTF-8 is an error.
func (r *Request) ReadText(relative string) (string, error) {
	data, err := r.ReadBytes(relative, maxReadBytes)
	if err != nil {
		return "", err
	}
	if !utf8.Valid(data) {
		return "", fmt.Errorf("Cannot read UTF-8 extractor input %s", relative)
	}
	return string(data), nil
}

// gitObjects is the examined commit's Git objects, in `git-objects` mode (Repository.Git), opened once, whichever
// goroutine asks first.
func (r *Request) gitObjects() (*gitObjects, error) {
	objectsLock.Lock()
	defer objectsLock.Unlock()
	if r.objects == nil {
		if r.Repository.Git == nil {
			return nil, errors.New("A git-objects request names no repository.git")
		}
		objects, err := openGitObjects(r.Repository.Git.Directory, r.Repository.Git.Tree)
		if err != nil {
			return nil, err
		}
		r.objects = objects
	}
	return r.objects, nil
}

// revisionFiles is the revision's own files, repository-relative, with the build outputs the definition declares: what
// [Request.Files] lists, before it narrows them to the project and the scope. Listed once, whichever goroutine asks
// first; it is never changed after.
func (r *Request) revisionFiles() (map[string]bool, error) {
	revisionLock.Lock()
	defer revisionLock.Unlock()
	if r.revision != nil {
		return r.revision, nil
	}
	names, err := r.revisionNames()
	if err != nil {
		return nil, err
	}
	revision := make(map[string]bool, len(names))
	for _, name := range names {
		if normalized, err := repositoryPath("", name); err == nil {
			revision[normalized] = true
		}
	}
	r.revision = revision
	return revision, nil
}

// revisionNames is the revision's own files, repository-relative, with the build outputs the definition declares.
func (r *Request) revisionNames() ([]string, error) {
	var names []string
	var err error
	switch {
	case r.Repository.Files != nil && r.Repository.Files.File != "":
		names, err = listedBefore(r.Repository.Files.File)
	case r.Repository.Mode == gitObjectsMode:
		var objects *gitObjects
		if objects, err = r.gitObjects(); err == nil {
			names = objects.files()
		}
	default:
		root, rootErr := r.RepositoryRoot()
		if rootErr != nil {
			return nil, rootErr
		}
		if r.Repository.Mode == "materialized" {
			names, err = walk(root)
		} else {
			names, err = listed(root)
		}
	}
	if err != nil {
		return nil, err
	}
	return append(names, r.Repository.BuildOutputs...), nil
}
