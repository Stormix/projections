package extractor

// A failure's summary (.decisions/0034-failure-summaries-are-the-sdks-words.md): what Run reports of an error extract
// returns.

import (
	"fmt"
	"os/exec"
	"reflect"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// bounded is text when it has at most maxSummaryChars characters, else at most that many of them followed by an
// ellipsis, as the Rust SDK cuts a summary. A cut inside a word keeps none of that word: a URL cut before its @host
// would keep credentials no redaction can recognise.
func bounded(text string) string {
	// Byte offsets: of the character after the first maxSummaryChars, and of the last space up to and including it.
	cut, space, count := -1, 0, 0
	for offset, character := range text {
		if unicode.IsSpace(character) {
			space = offset
		}
		if count == maxSummaryChars {
			cut = offset
			break
		}
		count++
	}
	if cut < 0 {
		return text
	}
	return strings.TrimRightFunc(text[:space], unicode.IsSpace) + "…"
}

// typeOf is the type err is, as a summary may say it (`*fs.PathError`): the first in its chain of Unwrap() error that
// isn't one of Go's own wrappers ([errors.New]'s, [fmt.Errorf]'s, [errors.Join]'s), or "" when none is.
func typeOf(err error) string {
	for depth := 0; err != nil && depth < maxFailureCauses; depth++ {
		name := reflect.TypeOf(err).String()
		if !slices.Contains(genericErrors, name) {
			if typeName.MatchString(name) {
				return name
			}
			return ""
		}
		wrapper, ok := err.(interface{ Unwrap() error })
		if !ok {
			return ""
		}
		err = wrapper.Unwrap()
	}
	return ""
}

// failedOf is the failure err reports, only in the SDK's words (.decisions/0034-failure-summaries-are-the-sdks-words.md):
// the [Failed] it wraps; else, for an error holding a program that failed, how it ended; else that the extractor failed,
// with err's type ([typeOf]). Never a message: one could repeat what a program was given or wrote, or a secret, and the
// summary is shared beyond the run's log, which keeps the whole error. Report a reason you want shared with [Fail].
func failedOf(err error) *Failed {
	return failedWith(err, SummariesSDK)
}

// failedWith is [failedOf], or with [SummariesMessages], the [Failed] err wraps, else how a program it holds ended,
// else err's message (its %w chain included, as Go writes it), cut as [bounded] cuts it, or the shared words for one
// that says nothing.
func failedWith(err error, summaries Summaries) (failed *Failed) {
	defer func() {
		if recover() != nil {
			failed = &Failed{Summary: messageExtractorFailed}
		}
	}()
	if reported := failureIn(err); reported != nil {
		return reported
	}
	program, _ := held(err, isProgram)
	if summaries == SummariesMessages {
		return &Failed{Summary: led(program, messagesOf(err, program))}
	}
	if program != nil {
		return &Failed{Summary: led(program, ended(program))}
	}
	if kind := typeOf(err); kind != "" {
		return &Failed{Summary: messageExtractorFailed + " with " + kind}
	}
	return &Failed{Summary: messageExtractorFailed}
}

// messagesOf is err's summary with [SummariesMessages]: each error's own words along its chain of Unwrap() error,
// outermost first, then how program, the failed program err holds, ended, never its own message; when the chain
// doesn't reach program, how it ended alone; when err holds none, its message.
func messagesOf(err error, program error) string {
	if program == nil {
		if said := strings.TrimSpace(err.Error()); said != "" {
			return bounded(said)
		}
		return messageExtractorFailed
	}
	var said []string
	for depth := 0; err != nil && depth < maxFailureCauses; depth++ {
		if err == program {
			return bounded(strings.Join(append(said, ended(program)), ": "))
		}
		message := strings.TrimSpace(err.Error())
		wrapper, ok := err.(interface{ Unwrap() error })
		var next error
		if ok {
			next = wrapper.Unwrap()
		}
		if next != nil {
			message = withoutRepeat(message, strings.TrimSpace(next.Error()))
		}
		message = withoutTool(message, program)
		if message != "" && !slices.Contains(said, message) {
			said = append(said, message)
		}
		if !ok {
			break
		}
		err = next
	}
	return ended(program)
}

// led is summary led by the purpose of program, a tool [Request.Run] ran, when it has one: the author's words for what
// the extractor was doing, cut as [bounded] cuts a summary.
func led(program error, summary string) string {
	ran, ok := program.(*ToolError)
	if !ok || oneLine(ran.Purpose) == "" {
		return summary
	}
	return bounded(oneLine(ran.Purpose) + " failed: " + summary)
}

// separators are the marks besides white space that may separate a message's own words from its cause's message.
const separators = ":;,-"

// withoutRepeat is message without said, its cause's message, when it ends with it whole, after nothing or a separator
// (white space, ":", ";", "," or "-"): the chain says it next. What's left loses its trailing separators. Words that only
// end as the cause's message does are the author's own.
func withoutRepeat(message, said string) string {
	before, repeats := strings.CutSuffix(message, said)
	if said == "" || !repeats {
		return message
	}
	last, _ := utf8.DecodeLastRuneInString(before)
	if before != "" && !unicode.IsSpace(last) && !strings.ContainsRune(separators, last) {
		return message
	}
	return strings.TrimRightFunc(before, func(character rune) bool {
		return unicode.IsSpace(character) || strings.ContainsRune(separators, character)
	})
}

// withoutTool is message without the whole message of program, a tool [Request.Run] ran, which ends with what it
// wrote: cut back to where that message starts, at message's start or after a ": " or "(", wherever it does. A message
// that quotes only part of what the tool wrote is the author's own text, as in every SDK.
func withoutTool(message string, program error) string {
	ran, ok := program.(*ToolError)
	if !ok {
		return message
	}
	whole := strings.TrimSpace(ran.Error())
	for from := 0; whole != "" && from <= len(message); {
		at := strings.Index(message[from:], whole)
		if at < 0 {
			break
		}
		at += from
		before := message[:at]
		if before == "" || strings.HasSuffix(before, ": ") || strings.HasSuffix(before, "(") {
			return strings.TrimRight(before, " \t\n:(")
		}
		from = at + 1
	}
	return message
}

// ended is how program, an error [isProgram] holds, ended: for a tool [Request.Run] ran, which tool and how.
func ended(program error) string {
	if ran, ok := program.(*ToolError); ok {
		return ran.Summary()
	}
	exited, ok := program.(*exec.ExitError)
	if !ok {
		return commandFailed
	}
	if code := exited.ExitCode(); code >= 0 {
		return fmt.Sprintf(commandExited, code)
	}
	return commandStopped + stoppedBy(exited.ProcessState)
}
