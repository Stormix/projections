package goorm

// Reading a Go source of the revision: a regular file, never through a symlink, and UTF-8, failing as the built-in
// reports it.

import (
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// failing is err reported as failing for summary, its own text the first error's message, at path when it names one.
// An error that already reports a failure is kept, so the more precise summary wins.
func failing(summary, path string, err error) error {
	var failed *extractor.Failed
	if errors.As(err, &failed) {
		return err
	}
	return extractor.Fail(summary, &extractor.Diagnostic{Message: err.Error(), Path: path})
}

// readSource is the text of the project's file relative, a file of the revision of at most 32 MiB, read as
// [extractor.Request.ReadBytes] reads it (never through a symlink, from the directory or the Git objects the runner
// gives), and UTF-8.
func readSource(request *extractor.Request, relative string) (string, error) {
	bytes, err := request.ReadBytes(relative, maxSourceBytes)
	if err != nil {
		return "", err
	}
	if problem := utf8Problem(bytes); problem != "" {
		return "", fmt.Errorf("Cannot read UTF-8 extractor input %s: %s", relative, problem)
	}
	return string(bytes), nil
}

// utf8Problem is what's wrong with text as UTF-8, as the reader has always said it, or "" when it is UTF-8.
func utf8Problem(text []byte) string {
	at := 0
	for at < len(text) {
		r, size := utf8.DecodeRune(text[at:])
		if r == utf8.RuneError && size == 1 {
			break
		}
		at += size
	}
	if at == len(text) {
		return ""
	}
	length := invalidLength(text[at:])
	if length == 0 {
		return fmt.Sprintf("incomplete utf-8 byte sequence from index %d", at)
	}
	return fmt.Sprintf("invalid utf-8 sequence of %d bytes from index %d", length, at)
}

// invalidLength is how many bytes of an invalid UTF-8 sequence are wrong, or 0 when the text ends inside one.
func invalidLength(text []byte) int {
	continuation := func(b byte) bool { return b&0xC0 == 0x80 }
	first := text[0]
	low, high := byte(0x80), byte(0xBF)
	width := 0
	switch {
	case first >= 0xC2 && first <= 0xDF:
		width = 2
	case first >= 0xE0 && first <= 0xEF:
		width = 3
		switch first {
		case 0xE0:
			low = 0xA0
		case 0xED:
			high = 0x9F
		}
	case first >= 0xF0 && first <= 0xF4:
		width = 4
		switch first {
		case 0xF0:
			low = 0x90
		case 0xF4:
			high = 0x8F
		}
	default:
		return 1
	}
	for index := 1; index < width; index++ {
		if index >= len(text) {
			return 0
		}
		if index == 1 && (text[1] < low || text[1] > high) || index > 1 && !continuation(text[index]) {
			return index
		}
	}
	return 0
}
