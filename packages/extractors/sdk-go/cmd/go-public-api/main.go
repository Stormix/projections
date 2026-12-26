// Command go-public-api is the go-public-api built-in: the default composition of publicapi's stages, run as an
// extractor process (the extractor request on stdin, the extraction on stdout). Projections runs it with the project's
// own Go toolchain. An extension is this program with stages of its own (see publicapi's README).
package main

import "github.com/githubnext/projections/packages/extractors/sdk-go/publicapi"

func main() { publicapi.Run(publicapi.Default) }
