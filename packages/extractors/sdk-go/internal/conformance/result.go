package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// resultCase is the environment variable that hands a result case to the extractor this driver runs as.
const resultCase = "PROJECTIONS_CONFORMANCE_CASE"

// resultOf is a result case: what its extractor prints around publishing, the child it runs, and the extraction it
// publishes or the failure it says.
type resultOf struct {
	Stdin json.RawMessage `json:"stdin"`
	Print struct {
		Before string `json:"before"`
		After  string `json:"after"`
	} `json:"print"`
	Child *struct {
		Command []string `json:"command"`
	} `json:"child"`
	Fail     string             `json:"fail"`
	Entities []extractor.Entity `json:"entities"`
}

// result runs the case's extractor as a process of its own, through extractor.Run, as the runner runs one: its exit
// status and what it wrote to stdout. The runner reads its result.
func result(text json.RawMessage) (any, error) {
	var c resultOf
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	executable, err := os.Executable()
	if err != nil {
		return nil, err
	}
	command := exec.Command(executable, "--result")
	command.Env = append(os.Environ(), resultCase+"="+string(text))
	command.Stdin = bytes.NewReader(c.Stdin)
	var stdout bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = os.Stderr
	err = command.Run()
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return nil, err
	}
	return map[string]any{"exit": command.ProcessState.ExitCode(), "stdout": stdout.String()}, nil
}

// publishing is the case's extractor: it prints, runs its child, then fails or returns its extraction for Run to
// publish, and prints once Run has.
func publishing() {
	var c resultOf
	if err := json.Unmarshal([]byte(os.Getenv(resultCase)), &c); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	extractor.Run(func(request *extractor.Request) (extractor.Extraction, error) {
		if c.Print.Before != "" {
			fmt.Println(c.Print.Before)
		}
		if c.Child != nil {
			child := exec.Command(c.Child.Command[0], c.Child.Command[1:]...)
			child.Stdout = os.Stdout
			child.Stderr = os.Stderr
			if err := child.Run(); err != nil {
				return extractor.Extraction{}, err
			}
		}
		if c.Fail != "" {
			return extractor.Extraction{}, extractor.Fail(c.Fail, nil)
		}
		return extractor.Extraction{Entities: c.Entities}, nil
	})
	if c.Print.After != "" {
		fmt.Println(c.Print.After)
	}
}
