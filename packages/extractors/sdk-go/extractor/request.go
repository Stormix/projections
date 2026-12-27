package extractor

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
)

// requestState is what a [Request] keeps besides the protocol's fields (protocol.go): the revision's files once listed,
// the subject checks, the warnings reported, and what reads keep: the revision's own files and its Git objects.
type requestState struct {
	files    []string
	subject  subject
	warnings []Diagnostic
	revision map[string]bool
	objects  *gitObjects
}

// ReadRequest reads the extractor request from r (os.Stdin in an extractor), failing with a clear message when there is none (r is a
// terminal), it isn't a JSON object or it speaks another protocol version.
func ReadRequest(r io.Reader) (*Request, error) {
	if file, ok := r.(*os.File); ok {
		if info, err := file.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
			return nil, errors.New(say(messageNoRequest))
		}
	}
	text, err := io.ReadAll(r)
	if err != nil {
		return nil, fmt.Errorf("The extractor request on stdin could not be read: %w", err)
	}
	decoder := json.NewDecoder(bytes.NewReader(text))
	decoder.UseNumber()
	var value any
	err = decoder.Decode(&value)
	if err == nil && decoder.More() {
		err = errors.New("more than one JSON value")
	}
	if err != nil {
		return nil, sayWrapping(messageRequestNotJson, err)
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, errors.New(say(messageRequestNotObject))
	}
	version, present := object["protocolVersion"]
	if number, isNumber := version.(json.Number); !isNumber || !isZero(number) {
		if !present {
			return nil, errors.New(say(messageRequestNoProtocolVersion, "protocolVersion", strconv.Itoa(ProtocolVersion)))
		}
		return nil, errors.New(say(messageRequestProtocolVersion, "version", quoted(version), "protocolVersion", strconv.Itoa(ProtocolVersion)))
	}
	var request Request
	if err := decodeNumbers(text, &request); err != nil {
		return nil, fmt.Errorf("The extractor request on stdin doesn't match the protocol: %w", err)
	}
	publishTo(request.Result)
	return &request, nil
}

func isZero(number json.Number) bool {
	f, err := number.Float64()
	return err == nil && f == ProtocolVersion
}

// Project is the definition's project, relative to the repository's root and /-separated; "" for the root.
func (r *Request) Project() string {
	return r.Repository.Project
}

// RepositoryRoot is the examined revision's root directory, Repository.Root. A request in git-objects mode has
// none, which is an error.
func (r *Request) RepositoryRoot() (string, error) {
	if r.Repository.Root == "" {
		return "", errors.New(say(messageNoRoot))
	}
	return r.Repository.Root, nil
}

// Root is the project's directory in the examined revision: read its files here, and give evidence relative to it.
func (r *Request) Root() (string, error) {
	root, err := r.RepositoryRoot()
	if err != nil {
		return "", err
	}
	return within(root, r.Project()), nil
}

// Checkout is the project's directory where its dependencies (node_modules, a virtualenv, a module cache) are
// installed, and whether there is one.
func (r *Request) Checkout() (string, bool) {
	if r.Repository.Checkout == "" {
		return "", false
	}
	return within(r.Repository.Checkout, r.Project()), true
}

// CacheDirectory is the custom extractor's own cache directory for its projection, and whether there is one: kept
// across runs and revisions for what it builds and downloads, never its extractions. There is none for a built-in or
// under container isolation.
func (r *Request) CacheDirectory() (string, bool) {
	if r.Cache == nil || r.Cache.Directory == "" {
		return "", false
	}
	return r.Cache.Directory, true
}

// ID is the projection's ID.
func (r *Request) ID() string {
	return r.Projection.ID
}

// Definition is the projection's definition, never nil.
func (r *Request) Definition() map[string]any {
	if r.Projection.Definition == nil {
		return map[string]any{}
	}
	return r.Projection.Definition
}

// Inputs is the definition's inputs, never nil. Their numbers are json.Number, as written; [Request.DecodeInputs]
// decodes them into your own types.
func (r *Request) Inputs() map[string]any {
	if inputs, ok := r.Projection.Definition["inputs"].(map[string]any); ok {
		return inputs
	}
	return map[string]any{}
}

// DecodeInputs decodes the definition's inputs into v, a pointer to a struct or map, as encoding/json does.
func (r *Request) DecodeInputs(v any) error {
	text, err := json.Marshal(r.Inputs())
	if err != nil {
		return err
	}
	if err := json.Unmarshal(text, v); err != nil {
		return fmt.Errorf("The definition's inputs don't fit %T: %w", v, err)
	}
	return nil
}

// Trusted is whether the run is trusted (--trust): call it before running repository code or ecosystem tools.
func (r *Request) Trusted() bool {
	return r.Capabilities.Trusted
}

// within is the project's directory under directory, as Python's os.path.join makes it, so every helper agrees.
func within(directory, project string) string {
	if project == "" {
		return directory
	}
	separator := string(os.PathSeparator)
	joined := strings.ReplaceAll(project, "/", separator)
	if strings.HasSuffix(directory, "/") || strings.HasSuffix(directory, separator) {
		return directory + joined
	}
	return directory + separator + joined
}
