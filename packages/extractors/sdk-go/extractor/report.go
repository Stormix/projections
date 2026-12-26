package extractor

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
)

// Diagnostic is a message about the examined revision, located where the extractor knows where: the file (relative
// to the project, /-separated), the line and column (from 1) in it, and the tool's code for it (TS2353, CS0246).
type Diagnostic struct {
	// Message says what is wrong; it may not be empty.
	Message string `json:"message"`
	// Path is the file, relative to the project, if the message names one.
	Path string `json:"path,omitempty"`
	// Line is the line in Path, from 1; 0 when unknown.
	Line int `json:"line,omitempty"`
	// Column is the column in Line, from 1; 0 when unknown.
	Column int `json:"column,omitempty"`
	// Code is the tool's code for the message, if it has one.
	Code string `json:"code,omitempty"`
}

// String is the diagnostic as one line: "src/app.go:12 E1: message", as much of its location and code as it has.
func (d Diagnostic) String() string {
	location := d.Path
	if location != "" && d.Line > 0 {
		location += fmt.Sprintf(":%d", d.Line)
		if d.Column > 0 {
			location += fmt.Sprintf(":%d", d.Column)
		}
	}
	switch {
	case location != "" && d.Code != "":
		return fmt.Sprintf("%s %s: %s", location, d.Code, d.Message)
	case location != "":
		return fmt.Sprintf("%s: %s", location, d.Message)
	case d.Code != "":
		return fmt.Sprintf("%s: %s", d.Code, d.Message)
	}
	return d.Message
}

func (d Diagnostic) check(label string) error {
	if strings.TrimSpace(d.Message) == "" {
		return errors.New(say(messageDiagnosticNeedsMessage, "label", label, "message", quoted(d.Message)))
	}
	for _, field := range [...]struct {
		name  string
		value int
	}{{"line", d.Line}, {"column", d.Column}} {
		// 0 is unknown, since Go has no absent number.
		if field.value < 0 {
			return errors.New(say(messageDiagnosticFieldNotPositive, "label", label, "field", field.name, "value", strconv.Itoa(field.value)))
		}
	}
	return nil
}

// Warn reports warning about the examined revision without failing: [Request.Finish] puts it beside the extraction,
// among its warnings, which the runner records with the saved extraction's limitations, and it is written to stderr.
// At most [MaxWarnings] are kept.
func (r *Request) Warn(warning Diagnostic) error {
	if err := warning.check("A warning"); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "warning: %s\n", warning)
	if len(r.warnings) < MaxWarnings {
		r.warnings = append(r.warnings, warning)
	}
	return nil
}

// Failed is an extractor's failure as it reports it: a summary of what went wrong and the first error it found,
// located when it knows where. Return one with [Fail]; [Run] writes it as the failure report.
type Failed struct {
	Summary string      `json:"summary"`
	First   *Diagnostic `json:"first,omitempty"`
}

// Error is the summary, then its first error.
func (f *Failed) Error() string {
	if f.First == nil {
		return f.Summary
	}
	stop := "."
	if strings.HasSuffix(f.Summary, ".") || strings.HasSuffix(f.Summary, "!") || strings.HasSuffix(f.Summary, "?") ||
		strings.HasSuffix(f.Summary, ":") {
		stop = ""
	}
	return fmt.Sprintf("%s%s First: %s", f.Summary, stop, f.First)
}

// Fail is the error for an extractor that failed for summary, the first error being first (nil when it found none
// to name). Return it from the extract function: [Run] writes it as the failure report, so the runner names that
// error rather than a line of stderr.
func Fail(summary string, first *Diagnostic) error {
	if strings.TrimSpace(summary) == "" {
		return errors.New(say(messageFailNeedsSummary, "function", "Fail", "summary", quoted(summary)))
	}
	if first != nil {
		if err := first.check("The first error"); err != nil {
			return err
		}
	}
	return &Failed{Summary: summary, First: first}
}

// FailureReport is the failure report for failed, with the warnings request reported (request may be nil).
func FailureReport(failed *Failed, request *Request) []byte {
	report := struct {
		ProtocolVersion int          `json:"protocolVersion"`
		Failure         *Failed      `json:"failure"`
		Warnings        []Diagnostic `json:"warnings,omitempty"`
	}{ProtocolVersion: ProtocolVersion, Failure: failed}
	if request != nil {
		report.Warnings = request.warnings
	}
	text, err := json.Marshal(report)
	if err != nil {
		// Strings and numbers only: it always marshals.
		panic(err)
	}
	return text
}
