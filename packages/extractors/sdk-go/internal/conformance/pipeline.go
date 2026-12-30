package main

import (
	"encoding/json"
	"errors"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor/pipeline"
)

// ran is a composition case's state: the names of the stages that ran.
type ran []string

// stage records its name when it runs; one named fails fails.
func stage(name string) pipeline.Stage[ran] {
	return pipeline.Stage[ran]{Name: name, Run: func(state *ran) error {
		if name == "fails" {
			return errors.New("the stage `fails` ran")
		}
		*state = append(*state, name)
		return nil
	}}
}

func named(names []string) []pipeline.Stage[ran] {
	var out []pipeline.Stage[ran]
	for _, name := range names {
		out = append(out, stage(name))
	}
	return out
}

// composition composes the case's stages as it says, then checks them or runs them, answering the names in order.
func composition(text json.RawMessage) (any, error) {
	var c struct {
		Stages     []string            `json:"stages"`
		Operations [][]json.RawMessage `json:"operations"`
		Run        bool                `json:"run"`
	}
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	composed := pipeline.Pipeline[ran](named(c.Stages))
	for _, operation := range c.Operations {
		var verb, name string
		if err := errors.Join(json.Unmarshal(operation[0], &verb), json.Unmarshal(operation[1], &name)); err != nil {
			return nil, err
		}
		var names []string
		var with string
		if len(operation) > 2 && json.Unmarshal(operation[2], &names) != nil {
			if err := json.Unmarshal(operation[2], &with); err != nil {
				return nil, err
			}
		}
		switch verb {
		case "before":
			composed = composed.Before(name, named(names)...)
		case "after":
			composed = composed.After(name, named(names)...)
		case "replace":
			composed = composed.Replace(name, stage(with))
		case "without":
			composed = composed.Without(name)
		default:
			return nil, errors.New("no operation " + verb)
		}
	}
	if c.Run {
		state := ran{}
		if err := composed.Run(&state); err != nil {
			return nil, err
		}
		return state, nil
	}
	if err := composed.Check(); err != nil {
		return nil, err
	}
	return composed.Names(), nil
}

// preservation runs the harness over the built-in's extraction and the extension's (again, the second time).
func preservation(text json.RawMessage) (any, error) {
	var c struct {
		BuiltIn  extractor.Extraction  `json:"builtIn"`
		Extended extractor.Extraction  `json:"extended"`
		Again    *extractor.Extraction `json:"again"`
	}
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	runs := 0
	found, err := pipeline.Preserve(
		func() (extractor.Extraction, error) { return c.BuiltIn, nil },
		func() (extractor.Extraction, error) {
			runs++
			if runs > 1 && c.Again != nil {
				return *c.Again, nil
			}
			return c.Extended, nil
		},
		nil,
	)
	if err != nil {
		return nil, err
	}
	return map[string]any{"added": found.Added}, nil
}

// wellFormed runs the harness over one extraction, as the built-in's and the extension's alike.
func wellFormed(text json.RawMessage) (any, error) {
	var c struct {
		Extraction extractor.Extraction `json:"extraction"`
	}
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	drawn := func() (extractor.Extraction, error) { return c.Extraction, nil }
	if _, err := pipeline.Preserve(drawn, drawn, nil); err != nil {
		return nil, err
	}
	return map[string]any{"wellFormed": true}, nil
}
