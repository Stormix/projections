package extractor

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// requestFor is a request for an empty revision in a fresh directory, trusted unless trusted is false, with the
// definition's execution settings.
func requestFor(t *testing.T, execution map[string]any, trusted bool) *Request {
	t.Helper()
	text, err := json.Marshal(map[string]any{
		"protocolVersion": 0,
		"projection":      map[string]any{"id": "tools", "definition": map[string]any{"id": "tools", "extractor": "tools", "execution": execution}},
		"repository": map[string]any{
			"root": t.TempDir(), "mode": "materialized",
			"revision": map[string]any{"kind": "commit", "ref": "HEAD", "commit": strings.Repeat("0", 40), "dirty": false},
		},
		"capabilities": map[string]any{"trusted": trusted, "network": false},
	})
	if err != nil {
		t.Fatal(err)
	}
	request, err := ReadRequest(strings.NewReader(string(text)))
	if err != nil {
		t.Fatal(err)
	}
	return request
}

// shell is sh running script, with args as $0, $1, …, as a tool. A test that runs one is skipped on Windows, which has
// no /bin/sh.
func shell(script string, args ...string) ToolCommand {
	return ToolCommand{Tool: "/bin/sh", Args: append([]string{"-c", script}, args...)}
}

// needsShell skips t where there's no /bin/sh.
func needsShell(t *testing.T) {
	t.Helper()
	if _, err := os.Stat("/bin/sh"); err != nil {
		t.Skip("no /bin/sh")
	}
}

// toolErr is the [*ToolError] running command fails with.
func toolErr(t *testing.T, request *Request, command ToolCommand) *ToolError {
	t.Helper()
	_, err := request.Run(command)
	var failed *ToolError
	if !errors.As(err, &failed) {
		t.Fatalf("got %v, want a *ToolError", err)
	}
	return failed
}

func TestAToolGetsItsArgumentsAsTheyAreNeverThroughAShell(t *testing.T) {
	needsShell(t)
	literal := "a; echo pwned $(id) `id` * > out | x"
	output, err := requestFor(t, nil, true).Run(shell(`printf '%s' "$0"`, literal))
	if err != nil || output.Stdout != literal {
		t.Fatalf("got %q, %v", output.Stdout, err)
	}
}

func TestBatchArgumentsAreCheckedOnEveryOS(t *testing.T) {
	for _, program := range []string{"tool.cmd", "tool.BAT", `C:\tools\tool.CmD`} {
		for _, character := range "\"%&|<>^!\r\n" {
			t.Run(fmt.Sprintf("%s/%U", program, character), func(t *testing.T) {
				err := checkBatchArguments(program, []string{"plain", "private" + string(character) + "value"})
				if err == nil || !strings.HasPrefix(err.Error(), "Argument 2 of a batch file holds a character cmd.exe reads as syntax") {
					t.Fatalf("got %v", err)
				}
				if strings.Contains(err.Error(), "private") {
					t.Fatal("the refusal quoted the argument")
				}
			})
		}
		if err := checkBatchArguments(program, []string{"", "with spaces", "with\ttabs", `C:\path with spaces\`, "é"}); err != nil {
			t.Fatal(err)
		}
	}
	for _, program := range []string{"tool.exe", "tool.cmd.exe", "tool"} {
		if err := checkBatchArguments(program, []string{"\"%&|<>^!\r\n"}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestABareNameResolvedToABatchFileIsCheckedBeforeStarting(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows PATHEXT resolution")
	}
	directory := t.TempDir()
	if err := os.WriteFile(filepath.Join(directory, "only-here.cmd"), []byte("@exit /b 0\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	command := ToolCommand{Tool: "only-here", Args: []string{"plain", "private&value"}, Dir: directory}
	_, err := runTool(command, map[string]string{"PATH": directory, "PATHEXT": ".CMD"}, DefaultStdout, 0)
	if err == nil || !strings.HasPrefix(err.Error(), "Argument 2 of a batch file") || strings.Contains(err.Error(), "private") {
		t.Fatalf("got %v", err)
	}
}

func TestAToolsStdoutIsBoundedByTheDefinitionsLimitAndItsOwn(t *testing.T) {
	needsShell(t)
	writes := shell("head -c 100 /dev/zero")
	over := toolErr(t, requestFor(t, map[string]any{"maxOutputBytes": 10}, true), writes)
	if over.Failure != ToolOutputTooLarge || over.Limit != 10 || over.Written != 100 {
		t.Fatalf("got %+v", over)
	}
	if got := failedOf(over).Summary; !strings.Contains(got, "wrote 100 bytes (100 bytes) to stdout, more than the extraction's limit of 10 bytes") {
		t.Fatalf("summary %q", got)
	}
	own := writes
	own.MaxStdout = 50
	toolErr(t, requestFor(t, map[string]any{"maxOutputBytes": 1000}, true), own)
	own.MaxStdout = 5000
	if output, err := requestFor(t, map[string]any{"maxOutputBytes": 1000}, true).Run(own); err != nil || len(output.Stdout) != 100 {
		t.Fatalf("got %d bytes, %v", len(output.Stdout), err)
	}
}

func TestAToolOverItsRunsOwnMaxStdoutIsToldToRaiseThatAndTheDefinitionsLimitOnlyWhenItMust(t *testing.T) {
	needsShell(t)
	wide := requestFor(t, map[string]any{"maxOutputBytes": 1000}, true)
	writes := func(bytes, cap int) ToolCommand {
		command := shell(fmt.Sprintf("head -c %d /dev/zero", bytes))
		command.MaxStdout = cap
		return command
	}
	own := toolErr(t, wide, writes(11, 10))
	if own.Limit != 10 || own.Written != 11 || own.ExtractionLimit != 1000 {
		t.Fatalf("got %+v", own)
	}
	want := "/bin/sh wrote 11 bytes (11 bytes) to stdout, more than the command's limit of 10 bytes (10 bytes), which its MaxStdout sets: set MaxStdout to at least 11 (it may be up to the extraction's limit of 1000 bytes, 1000 bytes)"
	if got := failedOf(own).Summary; got != want {
		t.Fatalf("summary %q", got)
	}
	both := failedOf(toolErr(t, wide, writes(2000, 10))).Summary
	if !strings.HasSuffix(both, "which its MaxStdout sets: set MaxStdout and execution.maxOutputBytes to at least 2000 (execution.maxOutputBytes may be up to 134217728, 128 MiB)") {
		t.Fatalf("summary %q", both)
	}
	// A cap above the definition's limit doesn't bind.
	definition := toolErr(t, wide, writes(2000, 5000))
	if definition.Limit != 1000 || definition.ExtractionLimit != 0 {
		t.Fatalf("got %+v", definition)
	}
	if got := failedOf(definition).Summary; !strings.Contains(got, "set execution.maxOutputBytes to at least 2000") {
		t.Fatalf("summary %q", got)
	}
}

func TestAToolThatDoesNotStartSaysWhichAndOnlyThat(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "no-such-tool")
	failed := toolErr(t, requestFor(t, nil, true), ToolCommand{Tool: missing, Args: []string{"--token=s3cr3t"}})
	if failed.Failure != ToolNotStarted {
		t.Fatalf("got %+v", failed)
	}
	if got := failedOf(fmt.Errorf("Token s3cr3t failed: %w", failed)).Summary; got != "Could not start "+missing {
		t.Fatalf("summary %q", got)
	}
}

func TestAToolThatFailsSaysHowItEndedInTheSummaryAndWhatItSaidOnlyInItsMessage(t *testing.T) {
	needsShell(t)
	failed := toolErr(t, requestFor(t, nil, true), shell("echo 'Authorization: Bearer s3cr3t' >&2; exit 3", "--token=s3cr3t"))
	if failed.ExitCode != 3 || !strings.Contains(failed.Error(), "exited with exit code 3: Authorization: Bearer s3cr3t") {
		t.Fatalf("got %+v: %v", failed, failed)
	}
	for _, summaries := range []Summaries{SummariesSDK, SummariesMessages} {
		if got := failedWith(failed, summaries).Summary; got != "/bin/sh exited with exit code 3" {
			t.Fatalf("summary %q", got)
		}
	}
}

func TestThePurposeLeadsEitherSummaryOnOneLineOnceAndABlankOneIsNone(t *testing.T) {
	needsShell(t)
	failing := func(purpose string) error {
		command := shell("exit 1")
		command.Purpose = purpose
		return fmt.Errorf("Cannot fetch the packages: %w", toolErr(t, requestFor(t, nil, true), command))
	}
	purposed := failing(" Fetching\n\tthe   packages ")
	if got := failedOf(purposed).Summary; got != "Fetching the packages failed: /bin/sh exited with exit code 1" {
		t.Fatalf("summary %q", got)
	}
	if got := failedWith(purposed, SummariesMessages).Summary; got != "Fetching the packages failed: Cannot fetch the packages: /bin/sh exited with exit code 1" {
		t.Fatalf("summary %q", got)
	}
	// What the tool said, which its message ends with, stays out of a summary that shares messages.
	said := shell("echo 'Authorization: Bearer s3cr3t' >&2; exit 1")
	said.Purpose = "Fetching the packages"
	wrapped := fmt.Errorf("Cannot fetch the packages: %w", toolErr(t, requestFor(t, nil, true), said))
	if got := failedWith(wrapped, SummariesMessages).Summary; got != "Fetching the packages failed: Cannot fetch the packages: /bin/sh exited with exit code 1" {
		t.Fatalf("summary %q", got)
	}
	both := errors.Join(purposed, failing("Fetching the packages"))
	if got := failedOf(both).Summary; strings.Count(got, "Fetching the packages") != 1 {
		t.Fatalf("summary %q", got)
	}
	for _, blank := range []string{"", " \n\t "} {
		if got := failedOf(failing(blank)).Summary; got != "/bin/sh exited with exit code 1" {
			t.Fatalf("summary %q", got)
		}
	}
}

func TestAToolGetsTheBaseEnvironmentTheGrantedVariablesAndItsOwnAlone(t *testing.T) {
	needsShell(t)
	t.Setenv("PROJECTIONS_TEST_GRANTED", "granted")
	t.Setenv("PROJECTIONS_TEST_NOT_GRANTED", "leaked")
	command := shell("env")
	command.Env = map[string]string{"OWN": "own"}
	output, err := requestFor(t, map[string]any{"environment": []string{"PROJECTIONS_TEST_GRANTED"}}, true).Run(command)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"PROJECTIONS_TEST_GRANTED=granted\n", "OWN=own\n", "TZ=UTC\n"} {
		if !strings.Contains(output.Stdout, want) {
			t.Fatalf("no %q in %q", want, output.Stdout)
		}
	}
	if strings.Contains(output.Stdout, "PROJECTIONS_TEST_NOT_GRANTED") {
		t.Fatalf("an ungranted variable in %q", output.Stdout)
	}
}

func TestAToolRunsOnlyInATrustedRunUnlessItRunsNoRepositoryCode(t *testing.T) {
	needsShell(t)
	untrusted := requestFor(t, nil, false)
	if _, err := untrusted.Run(shell("true")); err == nil || !strings.Contains(err.Error(), "pass --trust") {
		t.Fatalf("got %v", err)
	}
	command := shell("printf ok")
	command.SkipTrustCheck = true
	if output, err := untrusted.Run(command); err != nil || output.Stdout != "ok" {
		t.Fatalf("got %q, %v", output.Stdout, err)
	}
}

func TestOnlyTheEndOfAToolsStderrIsKeptFromTheStartOfALine(t *testing.T) {
	if got := tail([]byte("one\ntwo\nthree\n"), 8); got != toolOmitted+"three\n" {
		t.Fatalf("got %q", got)
	}
	if got := tail([]byte("short\n"), 8); got != "short\n" {
		t.Fatalf("got %q", got)
	}
}

// stacked is a wrapper that says exactly what the error it holds says, as a stack-trace wrapper does.
type stacked struct{ err error }

func (s stacked) Error() string { return s.err.Error() }
func (s stacked) Unwrap() error { return s.err }

func TestAMessageThatHoldsAFailedToolsMessageSharesNoneOfItsText(t *testing.T) {
	needsShell(t)
	failed := toolErr(t, requestFor(t, nil, true), shell("echo 'Authorization: Bearer s3cr3t' >&2; exit 3"))
	for _, err := range []error{
		fmt.Errorf("Building failed: %w", fmt.Errorf("%w", failed)),
		fmt.Errorf("Building failed: %w", stacked{failed}),
		fmt.Errorf("Building failed (%w)", failed),
		fmt.Errorf("Building failed: %s: %w", failed.Error(), fmt.Errorf("Running: %w", failed)),
	} {
		got := failedWith(err, SummariesMessages).Summary
		if strings.Contains(got, "s3cr3t") {
			t.Fatalf("summary %q", got)
		}
	}
	if got := failedWith(fmt.Errorf("Building failed: %w", stacked{failed}), SummariesMessages).Summary; got != "Building failed: /bin/sh exited with exit code 3" {
		t.Fatalf("summary %q", got)
	}
}

func TestAToolASignalStoppedSaysWhich(t *testing.T) {
	needsShell(t)
	failed := toolErr(t, requestFor(t, nil, true), shell("kill -KILL $$"))
	if got := failedOf(failed).Summary; got != "/bin/sh was stopped by SIGKILL" {
		t.Fatalf("summary %q", got)
	}
	err := exec.Command("/bin/sh", "-c", "kill -KILL $$").Run()
	if got := failedOf(fmt.Errorf("Building: %w", err)).Summary; got != "A command was stopped by SIGKILL" {
		t.Fatalf("summary %q", got)
	}
	if got := stoppedBy(nil); got != "a signal" {
		t.Fatalf("got %q", got)
	}
}

func TestWhatAToolWroteCutsBackOnlyAMessageThatHoldsItsWholeMessage(t *testing.T) {
	needsShell(t)
	failed := toolErr(t, requestFor(t, nil, true), shell("echo e >&2; exit 3"))
	if got := failedWith(fmt.Errorf("Reading the schema: %w", failed), SummariesMessages).Summary; got != "Reading the schema: /bin/sh exited with exit code 3" {
		t.Fatalf("summary %q", got)
	}
	// Quoting part of what it wrote is the author's own text.
	quoted := fmt.Errorf("Reading the schema (it said e): %w", failed)
	if got := failedWith(quoted, SummariesMessages).Summary; got != "Reading the schema (it said e): /bin/sh exited with exit code 3" {
		t.Fatalf("summary %q", got)
	}
}

func TestAToolAUnixSignalStoppedSaysWhichByName(t *testing.T) {
	needsShell(t)
	if runtime.GOOS == "windows" {
		t.Skip("a Unix signal")
	}
	failed := toolErr(t, requestFor(t, nil, true), shell("kill -USR1 $$"))
	if got := failedOf(failed).Summary; got != "/bin/sh was stopped by SIGUSR1" {
		t.Fatalf("summary %q", got)
	}
}

func TestAMessageThatEndsWithItsCausesWholeMessageSaysOnlyItsOwnWords(t *testing.T) {
	needsShell(t)
	failed := toolErr(t, requestFor(t, nil, true), shell("echo token=s3cr3t >&2; exit 3"))
	for _, separator := range []string{" - ", "\n", "; ", " ", ": "} {
		got := failedWith(fmt.Errorf("build failed"+separator+"%w", failed), SummariesMessages).Summary
		if got != "build failed: /bin/sh exited with exit code 3" {
			t.Fatalf("with %q: summary %q", separator, got)
		}
	}
	// Only the cause's whole message is cut: a tool that wrote "e" leaves the author's words whole.
	wroteE := toolErr(t, requestFor(t, nil, true), shell("echo e >&2; exit 3"))
	if got := failedWith(fmt.Errorf("Reading the schema - %w", wroteE), SummariesMessages).Summary; got != "Reading the schema: /bin/sh exited with exit code 3" {
		t.Fatalf("summary %q", got)
	}
}

func TestAToolNamedWithoutAPathIsFoundOnTheToolsOwnPath(t *testing.T) {
	needsShell(t)
	directory := t.TempDir()
	if err := os.WriteFile(filepath.Join(directory, "only-here"), []byte("#!/bin/sh\nprintf found\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	request := requestFor(t, nil, true)
	output, err := request.Run(ToolCommand{Tool: "only-here", Env: map[string]string{"PATH": directory}})
	if err != nil || output.Stdout != "found" {
		t.Fatalf("got %q, %v", output.Stdout, err)
	}
	missing := toolErr(t, request, ToolCommand{Tool: "not-anywhere", Env: map[string]string{"PATH": directory}})
	if got := failedOf(missing).Summary; missing.Failure != ToolNotStarted || got != "Could not start not-anywhere" {
		t.Fatalf("got %+v: %q", missing, got)
	}
}
