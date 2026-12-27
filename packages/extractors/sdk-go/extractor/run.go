package extractor

import (
	"fmt"
	"io"
	"os"
)

// Run runs an extractor: it reads the request on stdin, calls extract, adds what the subject checks found and the
// warnings it reported ([Request.Finish]) and publishes the extraction ([Result]). When any of it fails it publishes the
// failure report instead, so the runner names the failure rather than a line of stderr: the one extract returned
// ([Fail]), else one whose summary is only the SDK's words ([failedOf]), never the error's message. Then it writes
// "error: " and the message to stderr, the run's log the summary points to, and exits with status 1. Call it from your
// main function:
//
//	func main() { extractor.Run(extract) }
func Run(extract func(*Request) (Extraction, error)) {
	RunWith(SummariesSDK, extract)
}

// RunWith is [Run], its failure's summary as summaries says: [SummariesMessages] designates the error's message for
// output, and you then keep it free of a program's output and secrets.
func RunWith(summaries Summaries, extract func(*Request) (Extraction, error)) {
	request, err := respond(extract)
	if err != nil {
		reportFailure(os.Stdout, err, request, summaries)
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
}

// reportFailure publishes err's failure report, its summary as summaries says, to the request's result file or else
// stdout, unless the extractor already published its one document: an extraction [Result] wrote, after which a failure
// is the log's alone.
func reportFailure(stdout io.Writer, err error, request *Request, summaries Summaries) {
	resultOnce.Lock()
	defer resultOnce.Unlock()
	if resultWritten {
		return
	}
	_ = publish(stdout, FailureReport(failedWith(err, summaries), request))
	resultWritten = true
}

func respond(extract func(*Request) (Extraction, error)) (*Request, error) {
	request, err := ReadRequest(os.Stdin)
	if err != nil {
		return nil, err
	}
	extraction, err := extract(request)
	if err != nil {
		return request, err
	}
	if extraction, err = request.Finish(extraction); err != nil {
		return request, err
	}
	_, err = Result(extraction)
	return request, err
}
