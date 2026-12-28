package main

import (
	"bytes"
	"encoding/json"
	"errors"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// A protocol case: a request (or its text) and what to do with it, as packages/schemas/fixtures/sdk/protocol.json
// writes it.
type protocolCase struct {
	Stdin     json.RawMessage   `json:"stdin"`
	StdinText *string           `json:"stdinText"`
	Accessors []string          `json:"accessors"`
	Checks    [][2]string       `json:"checks"`
	Result    json.RawMessage   `json:"result"`
	Warnings  []json.RawMessage `json:"warnings"`
	Fail      []json.RawMessage `json:"fail"`
}

// protocol reads the case's request and either answers the accessors named, writes the checks' answers or the
// extraction, or the failure report.
func protocol(text json.RawMessage) (any, error) {
	var c protocolCase
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	input := []byte(c.Stdin)
	if c.StdinText != nil {
		input = []byte(*c.StdinText)
	}
	request, err := extractor.ReadRequest(bytes.NewReader(input))
	if err != nil {
		return nil, err
	}
	if c.Accessors != nil {
		values := map[string]any{}
		for _, name := range c.Accessors {
			if values[name], err = accessor(request, name); err != nil {
				return nil, err
			}
		}
		return values, nil
	}
	checked := []bool{}
	for _, check := range c.Checks {
		var found bool
		switch check[0] {
		case "subjectExists":
			found, err = request.SubjectExists(check[1])
		case "subjectMatches":
			found, err = request.SubjectMatches(check[1])
		default:
			return nil, errors.New("no check " + check[0])
		}
		if err != nil {
			return nil, err
		}
		checked = append(checked, found)
	}
	for _, warning := range c.Warnings {
		if err := request.Warn(diagnostic(warning)); err != nil {
			return nil, err
		}
	}
	if c.Fail != nil {
		var summary string
		if err := json.Unmarshal(c.Fail[0], &summary); err != nil {
			return nil, err
		}
		var first *extractor.Diagnostic
		if len(c.Fail) > 1 {
			located := diagnostic(c.Fail[1])
			first = &located
		}
		var failed *extractor.Failed
		if err := extractor.Fail(summary, first); !errors.As(err, &failed) {
			return nil, err
		}
		return raw(extractor.FailureReport(failed, request))
	}
	if c.Result == nil {
		return checked, nil
	}
	extraction, err := fromCase(c.Result)
	if err != nil {
		return nil, err
	}
	if extraction, err = native(request, extraction); err != nil {
		return nil, err
	}
	if extraction, err = request.Finish(extraction); err != nil {
		return nil, err
	}
	var out bytes.Buffer
	if _, err := extractor.Write(&out, extraction); err != nil {
		return nil, err
	}
	return raw(out.Bytes())
}

// diagnostic is a case's warning or first error: a message, or a diagnostic's fields.
func diagnostic(given json.RawMessage) extractor.Diagnostic {
	var message string
	if json.Unmarshal(given, &message) == nil {
		return extractor.Diagnostic{Message: message}
	}
	var located extractor.Diagnostic
	_ = json.Unmarshal(given, &located)
	return located
}

// accessor answers a case's accessor, by its TypeScript name.
func accessor(r *extractor.Request, name string) (any, error) {
	switch name {
	case "project":
		return r.Project(), nil
	case "repositoryRoot":
		return r.RepositoryRoot()
	case "root":
		return r.Root()
	case "checkout":
		if checkout, ok := r.Checkout(); ok {
			return checkout, nil
		}
		return nil, nil
	case "cacheDirectory":
		if directory, ok := r.CacheDirectory(); ok {
			return directory, nil
		}
		return nil, nil
	case "id":
		return r.ID(), nil
	case "definition":
		return r.Definition(), nil
	case "inputs":
		return r.Inputs(), nil
	case "trusted":
		return r.Trusted(), nil
	}
	return nil, errors.New("no accessor " + name)
}

// fromCase is the extraction a case's result describes, its items keyed by ID listed with those IDs, as an extractor
// written in Go would build it.
func fromCase(result json.RawMessage) (extractor.Extraction, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(result, &fields); err != nil {
		return extractor.Extraction{}, err
	}
	for _, name := range []string{"entities", "relationships"} {
		var keyed map[string]map[string]any
		if json.Unmarshal(fields[name], &keyed) != nil || keyed == nil {
			continue
		}
		listed := []map[string]any{}
		for id, item := range keyed {
			item["id"] = id
			listed = append(listed, item)
		}
		fields[name], _ = json.Marshal(listed)
	}
	text, _ := json.Marshal(fields)
	var extraction extractor.Extraction
	err := json.Unmarshal(text, &extraction)
	return extraction, err
}
