// Command conformance is the Go SDK's conformance driver (docs/contracts/extractors.md#conformance): it reads one case,
// {"family", "case"}, on stdin and writes {"value"} or {"error"} on stdout. Every case runs in this process: the SDK
// reads a request from any reader, and its failure report and extraction are values.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--extract" {
		extractor.RunWith(summaries(), extract)
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--result" {
		publishing()
		return
	}
	var given struct {
		Family string          `json:"family"`
		Case   json.RawMessage `json:"case"`
	}
	if err := json.NewDecoder(os.Stdin).Decode(&given); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	families := map[string]func(json.RawMessage) (any, error){
		"protocol":     protocol,
		"scope-globs":  protocol,
		"round-trip":   roundTrip,
		"failures":     failures,
		"result":       result,
		"composition":  composition,
		"preservation": preservation,
		"well-formed":  wellFormed,
		"contract":     contract,
		"tokens":       tokens,
	}
	// The answer: {"value"}, which may be a zero value, or {"error"}.
	answer := map[string]any{}
	if run, ok := families[given.Family]; !ok {
		answer["error"] = "this driver has no family " + given.Family
	} else if value, err := run(given.Case); err != nil {
		answer["error"] = err.Error()
	} else {
		answer["value"] = value
	}
	text, _ := json.Marshal(answer)
	os.Stdout.Write(text)
}

// raw is JSON text as a value of the answer: one document, as the runner reads an extractor's stdout, with nothing after
// it.
func raw(text []byte) (any, error) {
	var value any
	decoder := json.NewDecoder(bytes.NewReader(text))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("more than one JSON document: %q", text)
	}
	return value, nil
}

// roundTrip decodes a request or an extraction into this SDK's types and encodes it again.
func roundTrip(text json.RawMessage) (any, error) {
	var c struct {
		Message string          `json:"message"`
		Value   json.RawMessage `json:"value"`
	}
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	var encoded []byte
	if c.Message == "request" {
		request, err := extractor.ReadRequest(bytes.NewReader(c.Value))
		if err != nil {
			return nil, err
		}
		if encoded, err = json.Marshal(request); err != nil {
			return nil, err
		}
	} else {
		var extraction extractor.Extraction
		if err := json.Unmarshal(c.Value, &extraction); err != nil {
			return nil, err
		}
		var err error
		if encoded, err = json.Marshal(extraction); err != nil {
			return nil, err
		}
	}
	return raw(encoded)
}

// contracts is each contract constant by its name in the contract (maxWarnings): the value this SDK uses.
var contracts = map[string]any{
	"protocolVersion":   extractor.ProtocolVersion,
	"defaultSchema":     extractor.DefaultSchema,
	"maxWarnings":       extractor.MaxWarnings,
	"maxBasisParts":     extractor.MaxBasisParts,
	"maxBasisPartBytes": extractor.MaxBasisPartBytes,
	"maxRequestBytes":   extractor.MaxRequestBytes,
	"defaultStdout":     extractor.DefaultStdout,
	"maxStdout":         extractor.MaxStdout,
	"maxStderr":         extractor.MaxStderr,
	"maxErrorBytes":     extractor.MaxErrorBytes,
}

func contract(text json.RawMessage) (any, error) {
	var c struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	value, ok := contracts[c.Name]
	if !ok {
		return nil, errors.New("this SDK has no constant " + c.Name)
	}
	return value, nil
}

func tokens(text json.RawMessage) (any, error) {
	var c struct {
		Text      string `json:"text"`
		Estimator string `json:"estimator"`
		Family    string `json:"family"`
	}
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	estimate, err := extractor.EstimateTokens(c.Text, extractor.TokenSettings{Estimator: c.Estimator, Family: c.Family})
	if err != nil {
		return nil, err
	}
	return map[string]any{"expected": estimate}, nil
}
