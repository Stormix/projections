package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor/pipeline"
)

// quotedChars is how many characters of what a failed tool wrote a failures case's quote keeps.
const quotedChars = 60

// failureCase is the environment variable that hands a failures case to the extractor this driver runs as.
const failureCase = "PROJECTIONS_CONFORMANCE_FAILURE"

// failureOf is a failures case: the warnings its extractor reports, then the error it raises or the failure it says.
type failureOf struct {
	Warnings []string          `json:"warnings"`
	Raise    []string          `json:"raise"`
	Fail     []json.RawMessage `json:"fail"`
	Tools    []tool            `json:"tools"`
	Wrap     []wrap            `json:"wrap"`
	Stdin    json.RawMessage   `json:"stdin"`
}

// tool is a program a failures case runs, which fails: an argument list, or a command line sh runs; with runner, the
// SDK's runner runs it, given its purpose.
type tool struct {
	Command []string `json:"command"`
	Shell   string   `json:"shell"`
	Runner  bool     `json:"runner"`
	Purpose string   `json:"purpose"`
	// MaxStdout is the run's own stdout cap, 0 for none.
	MaxStdout int `json:"maxStdout"`
}

// wrap is one way a failures case wraps its tools' error, as its one set field says.
type wrap struct {
	Cause     *string `json:"cause"`
	Same      bool    `json:"same"`
	Dashed    *string `json:"dashed"`
	Repeat    *string `json:"repeat"`
	Embed     *string `json:"embed"`
	Quote     *string `json:"quote"`
	Stage     *string `json:"stage"`
	Aggregate *struct {
		Padding int `json:"padding"`
	} `json:"aggregate"`
}

// toolError is the error a tool ends with: as the SDK's runner runs it, with runner; else as Go runs a program, exec's,
// which says how it exited.
func toolError(request *extractor.Request, t tool) error {
	if t.Runner {
		if _, err := request.Run(extractor.ToolCommand{Tool: t.Command[0], Args: t.Command[1:], Purpose: t.Purpose, MaxStdout: t.MaxStdout}); err != nil {
			return err
		}
		return fmt.Errorf("the tool %q succeeded", t.Command)
	}
	command := t.Command
	if command == nil {
		// Go runs no command line itself, nor an argument list through a shell: sh -c runs one.
		command = []string{"sh", "-c", t.Shell}
	}
	if _, err := exec.Command(command[0], command[1:]...).Output(); err != nil {
		return err
	}
	return fmt.Errorf("the tool %q succeeded", command)
}

// wrapped is a failures case's tools' error, through each of its wraps in turn.
func wrapped(request *extractor.Request, c failureOf) error {
	var errs []error
	for _, t := range c.Tools {
		errs = append(errs, toolError(request, t))
	}
	err := errs[0]
	for _, w := range c.Wrap {
		switch {
		case w.Aggregate != nil:
			held := make([]error, 0, w.Aggregate.Padding+len(errs))
			for range w.Aggregate.Padding {
				held = append(held, errors.New(""))
			}
			err = errors.Join(append(held, errs...)...)
		case w.Cause != nil:
			err = fmt.Errorf("%s: %w", *w.Cause, err)
		case w.Dashed != nil:
			err = fmt.Errorf("%s - %w", *w.Dashed, err)
		case w.Same:
			err = fmt.Errorf("%w", err)
		case w.Repeat != nil:
			err = fmt.Errorf("%s: %w", *w.Repeat, err)
		case w.Embed != nil:
			err = fmt.Errorf("%s (%w)", *w.Embed, err)
		case w.Quote != nil:
			var exited *exec.ExitError
			if !errors.As(err, &exited) {
				return fmt.Errorf("a quoted tool didn't fail: %w", err)
			}
			wrote := []rune(string(exited.Stderr))
			err = fmt.Errorf("%s: %s: %w", *w.Quote, string(wrote[:min(len(wrote), quotedChars)]), err)
		case w.Stage != nil:
			raised := err
			var state ran
			err = pipeline.Pipeline[ran]{{Name: *w.Stage, Run: func(*ran) error { return raised }}}.Run(&state)
		}
	}
	return err
}

// failures runs the case's extractor as a process of its own, through extractor.Run, as the runner runs one: its
// failure report and exit status.
func failures(text json.RawMessage) (any, error) {
	var c failureOf
	if err := json.Unmarshal(text, &c); err != nil {
		return nil, err
	}
	executable, err := os.Executable()
	if err != nil {
		return nil, err
	}
	command := exec.Command(executable, "--extract")
	command.Env = append(os.Environ(), failureCase+"="+string(text))
	command.Stdin = bytes.NewReader(c.Stdin)
	var stdout, stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr
	err = command.Run()
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return nil, err
	}
	report, err := raw(stdout.Bytes())
	if err != nil {
		return nil, fmt.Errorf("the extractor wrote no failure report: %w (%q)", err, stdout.String())
	}
	return map[string]any{"exit": command.ProcessState.ExitCode(), "report": report, "stderr": stderr.String()}, nil
}

// extract is the case's extractor: it warns, then returns the error the case raises, each message wrapping the next.
func extract(request *extractor.Request) (extractor.Extraction, error) {
	var c failureOf
	if err := json.Unmarshal([]byte(os.Getenv(failureCase)), &c); err != nil {
		return extractor.Extraction{}, err
	}
	for _, warning := range c.Warnings {
		if err := request.Warn(extractor.Diagnostic{Message: warning}); err != nil {
			return extractor.Extraction{}, err
		}
	}
	if c.Fail != nil {
		var summary string
		if err := json.Unmarshal(c.Fail[0], &summary); err != nil {
			return extractor.Extraction{}, err
		}
		var first *extractor.Diagnostic
		if len(c.Fail) > 1 {
			first = &extractor.Diagnostic{}
			if err := json.Unmarshal(c.Fail[1], first); err != nil {
				return extractor.Extraction{}, err
			}
		}
		return extractor.Extraction{}, extractor.Fail(summary, first)
	}
	if len(c.Tools) > 0 {
		return extractor.Extraction{}, wrapped(request, c)
	}
	err := errors.New(c.Raise[len(c.Raise)-1])
	for i := len(c.Raise) - 2; i >= 0; i-- {
		err = fmt.Errorf("%s: %w", c.Raise[i], err)
	}
	return extractor.Extraction{}, err
}

// summaries is what the failures case the runner gave this process asks its summary to share: its messages with
// `summaries` `messages`, else only the SDK's words.
func summaries() extractor.Summaries {
	var given struct {
		Summaries string `json:"summaries"`
	}
	if json.Unmarshal([]byte(os.Getenv(failureCase)), &given) == nil && given.Summaries == "messages" {
		return extractor.SummariesMessages
	}
	return extractor.SummariesSDK
}
