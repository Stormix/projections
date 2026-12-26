// Command go-request-flows is the go-request-flows built-in: the default composition of requestflows' stages, run as
// an extractor process (the extractor request on stdin, the extraction on stdout). Projections runs it with the
// project's own Go toolchain. An extension is this program with stages of its own (see requestflows' README).
package main

import "github.com/githubnext/projections/packages/extractors/sdk-go/requestflows"

func main() { requestflows.Run(requestflows.Default) }
