package extractor

// Running a tool as [Request.Run] does: its stdout bounded, the end of its stderr kept, and how it failed a [*ToolError]
// a failure's summary says in the SDK's words.

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"unicode/utf8"
)

// toolOmitted precedes the kept end of a longer output.
const toolOmitted = "[earlier output omitted]\n"

// shownToolBytes is how much of a failed tool's output its message keeps, in bytes: with the extractor's context
// around it, it stays inside the 4,096 characters of an extractor's stderr that the runner shows.
const shownToolBytes = 3 * 1024

// toolChunkBytes is how much of a pipe one read takes.
const toolChunkBytes = 8 * 1024

// ToolFailure is how a tool the SDK's runner ran failed.
type ToolFailure int

const (
	// ToolNotStarted is a tool that didn't start: it doesn't exist, isn't executable, or its directory is missing.
	ToolNotStarted ToolFailure = iota + 1
	// ToolExited is a tool that ran and exited with a status other than 0, or that a signal stopped.
	ToolExited
	// ToolOutputTooLarge is a tool that wrote more to stdout than the extraction may read.
	ToolOutputTooLarge
	// ToolOutputNotUTF8 is a tool whose stdout isn't UTF-8.
	ToolOutputNotUTF8
)

// ToolError is a tool [Request.Run] ran that couldn't run to a usable result. A failure's summary says only which tool
// and how ([ToolError.Summary]), led by its Purpose; its message, for the run's log, ends with what the tool said.
type ToolError struct {
	// Tool is the program, as the command named it.
	Tool string
	// Purpose is what the extractor was doing when it failed, as the command's Purpose said it, on one line.
	Purpose string
	// Failure is how it failed.
	Failure ToolFailure
	// ExitCode is its exit code, -1 when a signal stopped it (with [ToolExited]).
	ExitCode int
	// Stdout is what it wrote to stdout, up to the limit it was held to.
	Stdout []byte
	// Stderr is the end of what it wrote to stderr, as [ToolOutput.Stderr] keeps it.
	Stderr string
	// Limit is the most it could write to stdout (with [ToolOutputTooLarge]).
	Limit int
	// Written is how much it wrote to stdout, -1 when that was more than [MaxStdout] (with [ToolOutputTooLarge]).
	Written int
	// ExtractionLimit is the extraction's limit when the command's own, lower [ToolCommand.MaxStdout] was Limit; 0 when
	// Limit is the extraction's.
	ExtractionLimit int
	// Err is os/exec's error, when it has one.
	Err error
}

// Summary is what a failure's summary says of it, in the SDK's words: which tool and how, never what it was given or
// wrote.
func (e *ToolError) Summary() string {
	switch e.Failure {
	case ToolNotStarted:
		return "Could not start " + e.Tool
	case ToolOutputTooLarge:
		return tooMuch(e.Tool, e.Limit, e.Written, e.ExtractionLimit)
	case ToolOutputNotUTF8:
		return "Extractor tool stdout is not UTF-8"
	}
	if e.ExitCode < 0 {
		var exited *exec.ExitError
		var state *os.ProcessState
		if errors.As(e.Err, &exited) {
			state = exited.ProcessState
		}
		return e.Tool + " was stopped by " + stoppedBy(state)
	}
	return fmt.Sprintf("%s exited with exit code %d", e.Tool, e.ExitCode)
}

// Error is its [ToolError.Summary] then, for a tool that exited, what it said: the end of its stderr or, when that is
// blank, of its stdout.
func (e *ToolError) Error() string {
	if said := e.said(); said != "" {
		return e.Summary() + ": " + said
	}
	return e.Summary()
}

// said is what a tool that exited said: the end of its stderr or, when that is blank, of its stdout, trimmed as a
// wrapper's message is, so one that repeats it says only its own words; "" for any other failure.
func (e *ToolError) said() string {
	if e.Failure != ToolExited {
		return ""
	}
	said := e.Stderr
	if strings.TrimSpace(strings.TrimPrefix(said, toolOmitted)) == "" {
		said = string(e.Stdout)
	}
	return strings.TrimSpace(tail([]byte(strings.TrimLeft(said, "\r\n")), shownToolBytes))
}

// Unwrap is os/exec's error, when it has one.
func (e *ToolError) Unwrap() error { return e.Err }

// signalNames are the signals every platform Go runs on names, by their POSIX names; [platformSignals] has the rest a
// platform names.
var signalNames = map[syscall.Signal]string{
	syscall.SIGHUP: "SIGHUP", syscall.SIGINT: "SIGINT", syscall.SIGQUIT: "SIGQUIT", syscall.SIGILL: "SIGILL",
	syscall.SIGTRAP: "SIGTRAP", syscall.SIGABRT: "SIGABRT", syscall.SIGBUS: "SIGBUS", syscall.SIGFPE: "SIGFPE",
	syscall.SIGKILL: "SIGKILL", syscall.SIGSEGV: "SIGSEGV", syscall.SIGPIPE: "SIGPIPE", syscall.SIGALRM: "SIGALRM",
	syscall.SIGTERM: "SIGTERM",
}

// stoppedBy is what stopped the process that ended as state says, said after "was stopped by": its signal's name when
// the platform knows it (SIGKILL), else "signal" and its number, or "a signal" when state doesn't say which.
func stoppedBy(state *os.ProcessState) string {
	if state == nil {
		return "a signal"
	}
	status, ok := state.Sys().(syscall.WaitStatus)
	if !ok || !status.Signaled() {
		return "a signal"
	}
	return signalName(status.Signal())
}

// signalName is signal's name when the platform knows it (SIGKILL), else "signal" and its number.
func signalName(signal syscall.Signal) string {
	if name, known := signalNames[signal]; known {
		return name
	}
	if name, known := platformSignals[signal]; known {
		return name
	}
	return fmt.Sprintf("signal %d", int(signal))
}

// tooMuch is what tool writing written bytes (-1: more than [MaxStdout]) past limit says: the command's own MaxStdout
// when that was limit, below the extraction's (extraction, 0 for none), else the definition's execution.maxOutputBytes.
func tooMuch(tool string, limit, written, extraction int) string {
	maximum := sizeText(MaxStdout)
	if written >= 0 && extraction > 0 {
		over := fmt.Sprintf("%s wrote %d bytes (%s) to stdout, more than the command's limit of %d bytes (%s), which its MaxStdout sets", tool, written, sizeText(written), limit, sizeText(limit))
		if written <= extraction {
			return fmt.Sprintf("%s: set MaxStdout to at least %d (it may be up to the extraction's limit of %d bytes, %s)", over, written, extraction, sizeText(extraction))
		}
		return fmt.Sprintf("%s: set MaxStdout and execution.maxOutputBytes to at least %d (execution.maxOutputBytes may be up to %d, %s)", over, written, MaxStdout, maximum)
	}
	if written < 0 {
		return fmt.Sprintf("%s wrote more than %d bytes (%s) to stdout, the most execution.maxOutputBytes may allow: narrow what the projection extracts (its inputs or execution.scope) or split it into several", tool, MaxStdout, maximum)
	}
	return fmt.Sprintf("%s wrote %d bytes (%s) to stdout, more than the extraction's limit of %d bytes (%s), which execution.maxOutputBytes sets: set execution.maxOutputBytes to at least %d (it may be up to %d, %s)", tool, written, sizeText(written), limit, sizeText(limit), written, MaxStdout, maximum)
}

// sizeText is bytes for people: 64 MiB, 1.5 MiB, 812 KiB, 96 bytes.
func sizeText(bytes int) string {
	const kibibyte, mebibyte = 1024, 1024 * 1024
	switch {
	case bytes >= mebibyte && bytes%mebibyte == 0:
		return fmt.Sprintf("%d MiB", bytes/mebibyte)
	case bytes >= mebibyte:
		return fmt.Sprintf("%.1f MiB", float64(bytes)/mebibyte)
	case bytes >= kibibyte:
		return fmt.Sprintf("%d KiB", bytes/kibibyte)
	}
	return fmt.Sprintf("%d bytes", bytes)
}

// tail is the last maximum bytes of written, from the start of a line, after toolOmitted when anything was left out: a
// line the cut falls inside is left out whole, since its end alone can hold what its start would have marked, such as
// a URL's password without its ://.
func tail(written []byte, maximum int) string {
	if len(written) <= maximum {
		return string(written)
	}
	kept := written[len(written)-maximum:]
	if written[len(written)-maximum-1] != '\n' {
		// A line the cut falls inside, and nothing past it when it has no end here.
		kept = kept[bytes.IndexByte(kept, '\n')+1:]
		if bytes.IndexByte(written[len(written)-maximum:], '\n') < 0 {
			kept = nil
		}
	}
	return toolOmitted + string(kept)
}

// readBounded reads pipe to its end, keeping up to limit bytes, and counts how much it wrote, up to past [MaxStdout].
func readBounded(pipe io.Reader, limit int) ([]byte, int) {
	var output []byte
	written := 0
	buffer := make([]byte, toolChunkBytes)
	for {
		count, err := pipe.Read(buffer)
		written += count
		if written <= limit {
			output = append(output, buffer[:count]...)
		}
		if err != nil || written > MaxStdout {
			return output, written
		}
	}
}

// readEnd is the end of what pipe writes: its last [MaxStderr] bytes, and one more to tell whether the cut falls between
// lines.
func readEnd(pipe io.Reader) []byte {
	var kept []byte
	buffer := make([]byte, toolChunkBytes)
	for {
		count, err := pipe.Read(buffer)
		kept = append(kept, buffer[:count]...)
		if len(kept) > 2*(MaxStderr+1) {
			kept = append([]byte(nil), kept[len(kept)-MaxStderr-1:]...)
		}
		if err != nil {
			return kept
		}
	}
}

// checkArgv fails unless tool and args are a nonempty argument list without NULs.
func checkArgv(tool string, args []string) error {
	if tool == "" {
		return errors.New("Extractor command must be a nonempty argv without NULs")
	}
	for _, arg := range append([]string{tool}, args...) {
		if strings.ContainsRune(arg, 0) {
			return errors.New("Extractor command must be a nonempty argv without NULs")
		}
	}
	return nil
}

// runTool runs command in its Dir with exactly environment, its stdout bounded to limit bytes (at most [MaxStdout]): a
// tool that writes more fails, saying how much it wrote, counted up to [MaxStdout], and which setting raises limit:
// the command's MaxStdout when extraction, the extraction's limit, is above it (0: limit is the extraction's). Only the
// end of stderr is kept.
func runTool(command ToolCommand, environment map[string]string, limit, extraction int) (ToolOutput, error) {
	if err := checkArgv(command.Tool, command.Args); err != nil {
		return ToolOutput{}, err
	}
	failed := &ToolError{Tool: command.Tool, Purpose: oneLine(command.Purpose), Limit: min(max(limit, 0), MaxStdout), ExtractionLimit: extraction}
	program, err := resolved(command.Tool, environment)
	if err != nil {
		failed.Failure, failed.Err = ToolNotStarted, err
		return ToolOutput{}, failed
	}
	if err := checkWindowsBatchArguments(program, command.Args); err != nil {
		return ToolOutput{}, err
	}
	process := exec.Command(program, command.Args...)
	// The program as it was named, as a shell would give it.
	process.Args[0] = command.Tool
	process.Dir = command.Dir
	process.Env = []string{}
	for name, value := range environment {
		process.Env = append(process.Env, name+"="+value)
	}
	process.Stdin = bytes.NewReader(command.Stdin)
	stdout, err := process.StdoutPipe()
	if err == nil {
		var stderr io.ReadCloser
		if stderr, err = process.StderrPipe(); err == nil {
			err = process.Start()
			if err == nil {
				return finished(process, stdout, stderr, failed)
			}
		}
	}
	failed.Failure, failed.Err = ToolNotStarted, err
	return ToolOutput{}, failed
}

// finished waits for process, which runTool started, reading its stdout and stderr: what it wrote, or failed saying how
// it failed.
func finished(process *exec.Cmd, stdout, stderr io.Reader, failed *ToolError) (ToolOutput, error) {
	kept := make(chan []byte, 1)
	go func() { kept <- readEnd(stderr) }()
	output, written := readBounded(stdout, failed.Limit)
	if written > MaxStdout {
		// The reader stopped early; stop the tool rather than wait on a full pipe.
		_ = process.Process.Kill()
		_, _ = io.Copy(io.Discard, stdout)
	}
	failed.Stderr = tail(<-kept, MaxStderr)
	err := process.Wait()
	if written > failed.Limit {
		failed.Failure, failed.Written = ToolOutputTooLarge, written
		if written > MaxStdout {
			failed.Written = -1
		}
		return ToolOutput{}, failed
	}
	var exited *exec.ExitError
	if errors.As(err, &exited) {
		failed.Failure, failed.ExitCode, failed.Stdout, failed.Err = ToolExited, exited.ExitCode(), output, err
		return ToolOutput{}, failed
	}
	if err != nil {
		// Its stdin couldn't be written, or its output read: it ended as its exit code says.
		failed.Failure, failed.ExitCode, failed.Stdout, failed.Err = ToolExited, process.ProcessState.ExitCode(), output, err
		return ToolOutput{}, failed
	}
	if !utf8.Valid(output) {
		failed.Failure = ToolOutputNotUTF8
		return ToolOutput{}, failed
	}
	return ToolOutput{Stdout: string(output), Stderr: failed.Stderr}, nil
}
