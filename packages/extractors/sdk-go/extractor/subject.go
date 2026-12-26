package extractor

import (
	"errors"
	"regexp"
	"slices"
	"strings"
)

// Presence is whether what the projection describes, its subject (a workflow, a manifest, a schema file), exists
// at the examined revision. Empty is unknown: not reported.
type Presence string

// The presences an extraction may report.
const (
	// Present: the subject exists, though it may be empty.
	Present Presence = "present"
	// Absent: the subject doesn't exist, so the extraction has no items and MissingInputs names what is missing.
	Absent Presence = "absent"
)

// subject is what the extractor found of its subject: the anchors it checked, whether any exists and those missing.
type subject struct {
	checked, found bool
	missing        []string
}

func (s *subject) record(name string, exists bool) {
	s.checked = true
	s.found = s.found || exists
	if !exists && !slices.Contains(s.missing, name) {
		s.missing = append(s.missing, name)
	}
}

// anchorName is an anchor as the extraction names it: without a leading ./ or a trailing /; "" for the project
// itself, which only a path anchor may name.
func anchorName(anchor string, glob bool) (string, error) {
	invalid := errors.New(say(messageAnchorInvalid, "anchor", quoted(anchor)))
	if strings.TrimSpace(anchor) == "" {
		return "", invalid
	}
	if strings.HasPrefix(anchor, "/") || slices.Contains(strings.Split(anchor, "/"), "..") {
		return "", errors.New(say(messageAnchorOutsideProject, "anchor", quoted(anchor)))
	}
	name := anchor
	for strings.HasPrefix(name, "./") {
		name = name[2:]
	}
	name = strings.TrimRight(name, "/")
	if name == "" || name == "." {
		if glob {
			return "", invalid
		}
		return "", nil
	}
	return name, nil
}

// globExpression is pattern in the SDKs' glob grammar: * within a folder, ** across folders, **/ any folders, ?
// one character.
func globExpression(pattern string) *regexp.Regexp {
	var source strings.Builder
	source.WriteString("^")
	for i := 0; i < len(pattern); i++ {
		switch {
		case strings.HasPrefix(pattern[i:], "**/"):
			source.WriteString("(?:.*/)?")
			i += 2
		case strings.HasPrefix(pattern[i:], "**"):
			source.WriteString(".*")
			i++
		case pattern[i] == '*':
			source.WriteString("[^/]*")
		case pattern[i] == '?':
			source.WriteString("[^/]")
		default:
			source.WriteString(regexp.QuoteMeta(pattern[i : i+1]))
		}
	}
	source.WriteString("$")
	return regexp.MustCompile(source.String())
}

// listing is Files, listed once for the subject checks.
func (r *Request) listing() ([]string, error) {
	if r.files == nil {
		files, err := r.Files()
		if err != nil {
			return nil, err
		}
		r.files = files
	}
	return r.files, nil
}

// SubjectExists is whether path, an anchor of what the projection describes (its subject: a workflow, a manifest, a
// schema file), is one of the project's [Request.Files] or a folder holding some. [Request.Finish] reports the
// subject's presence: [Absent] when no anchor checked exists (the extraction must then have no items, and names those
// anchors in MissingInputs), else [Present], when anchors checked beside one that exists, such as a fallback location,
// aren't missing. Don't check inputs whose absence leaves the subject in place this way.
func (r *Request) SubjectExists(path string) (bool, error) {
	name, err := anchorName(path, false)
	if err != nil {
		return false, err
	}
	if err := r.requireInScope(name, false); err != nil {
		return false, err
	}
	files, err := r.listing()
	if err != nil {
		return false, err
	}
	exists := name == "" || slices.ContainsFunc(files, func(file string) bool {
		return file == name || strings.HasPrefix(file, name+"/")
	})
	r.subject.record(name, exists)
	return exists, nil
}

// SubjectMatches is [Request.SubjectExists] for a glob anchor: whether pattern (* within a folder, ** across folders,
// ? one character) matches one of the project's [Request.Files]. One that matches none is a missing input when no
// anchor exists. Like a path anchor, a pattern without a wildcard outside a declared scope is an error; one with a
// wildcard is matched within the scope.
func (r *Request) SubjectMatches(pattern string) (bool, error) {
	name, err := anchorName(pattern, true)
	if err != nil {
		return false, err
	}
	if err := r.requireInScope(name, true); err != nil {
		return false, err
	}
	files, err := r.listing()
	if err != nil {
		return false, err
	}
	expression := globExpression(name)
	matches := slices.ContainsFunc(files, expression.MatchString)
	r.subject.record(name, matches)
	return matches, nil
}

// Finish is e with what the extractor found of its subject through [Request.SubjectExists] and
// [Request.SubjectMatches]: when none of the anchors it checked exists, or e reports its Presence as [Absent] itself,
// the anchors it lacks added to MissingInputs (once one exists, those checked beside it aren't missing), and, when it
// checked any and e doesn't report its Presence itself, Presence: [Absent] when none exists, else [Present]. It fails
// when none exists but e has items, as an absent subject has none. [Run] calls it, as the Rust SDK's serve calls
// Context::finish; call it yourself before [Result] when you don't use Run.
func (r *Request) Finish(e Extraction) (Extraction, error) {
	e.Warnings = append(slices.Clone(e.Warnings), r.warnings...)
	if len(r.subject.missing) > 0 && (!r.subject.found || e.Presence == Absent) {
		missing := slices.Concat(e.MissingInputs, r.subject.missing)
		slices.Sort(missing)
		e.MissingInputs = slices.Compact(missing)
	}
	if r.subject.checked && e.Presence == "" {
		if !r.subject.found && (len(e.Entities) > 0 || len(e.Relationships) > 0) {
			missing := slices.Sorted(slices.Values(r.subject.missing))
			return e, errors.New(say(messageSubjectAbsentWithItems, "missing", strings.Join(missing, ", ")))
		}
		e.Presence = Present
		if !r.subject.found {
			e.Presence = Absent
		}
	}
	return e, nil
}
