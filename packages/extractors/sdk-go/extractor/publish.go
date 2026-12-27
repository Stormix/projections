package extractor

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
)

// Publishing the extractor's one document, the extraction or a failure report (.decisions/0070-extractor-result-file.md):
// to the file the request names in `result`, written beside it and renamed to it once, so nothing else the process
// prints can mix with it; else to stdout, as the runner reads it from an extractor that doesn't publish one.

// resultFileMode is the mode of the result file: readable by anyone who reaches it, which the private directory the runner puts it in limits to the runner, whose user a container engine may map the extractor's away from (rootless Podman's does).
const resultFileMode = 0o644

// resultTarget is where the runner asked for the document, once [ReadRequest] read a request naming a file. Held by
// resultOnce, as the document it publishes is.
var resultTarget *ResultFile

// publishTo records where to publish the document, when result names a file the SDK can publish to.
func publishTo(result *ResultFile) {
	if result == nil || !filepath.IsAbs(result.File) || result.MaxBytes < 1 {
		return
	}
	resultOnce.Lock()
	defer resultOnce.Unlock()
	target := *result
	resultTarget = &target
}

// publish writes document, the one document, whole: to the request's result file, written to `<file>.tmp` (which
// must not exist), closed, then renamed to it; else to stdout. Called holding resultOnce.
func publish(stdout io.Writer, document []byte) error {
	if resultTarget == nil {
		_, err := stdout.Write(document)
		return err
	}
	temporary := resultTarget.File + ".tmp"
	file, err := os.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, resultFileMode)
	if err != nil {
		return err
	}
	// Its mode as said, whatever the umask took from it.
	if err := file.Chmod(resultFileMode); err != nil {
		_ = file.Close()
		return err
	}
	if _, err := file.Write(document); err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(temporary, resultTarget.File)
}

// Result publishes the extraction, to the file the request names in `result` or else to stdout, and returns it as
// written ([Write]). Call it once, with everything; a second call is an error. An extraction larger than the runner
// reads is a [Fail] saying so, in the shared words.
func Result(e Extraction) (Extraction, error) {
	resultOnce.Lock()
	defer resultOnce.Unlock()
	if resultWritten {
		return e, errors.New(say(messageResultWrittenTwice, "function", "Result"))
	}
	var document bytes.Buffer
	normalized, err := Write(&document, e)
	if err != nil {
		return normalized, err
	}
	if resultTarget != nil && document.Len() > resultTarget.MaxBytes {
		return normalized, Fail(say(messageResultTooLarge, "bytes", strconv.Itoa(document.Len()),
			"maxBytes", strconv.Itoa(resultTarget.MaxBytes)), nil)
	}
	if err := publish(os.Stdout, document.Bytes()); err != nil {
		return normalized, fmt.Errorf("The extraction could not be written: %w", err)
	}
	resultWritten = true
	return normalized, nil
}

// Log writes args to stderr, the run's log, as [fmt.Println] formats them. The way to write diagnostics: stdout isn't
// the extraction's any more, but stderr is always the log. A warning that should be shown with the projection is
// [Request.Warn]'s, which reports it in the extraction.
func Log(args ...any) {
	fmt.Fprintln(os.Stderr, args...)
}
