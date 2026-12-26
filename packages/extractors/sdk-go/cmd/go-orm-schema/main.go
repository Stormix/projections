// Command go-orm-schema is the go-orm-schema built-in: the default composition of goorm's stages, run as an extractor
// process (the extractor request on stdin, the extraction on stdout). Projections runs it with the machine's Go,
// outside the repository, and it reads the repository's Go source as text, so it needs no --trust. An extension is this
// program with stages of its own (see goorm's README).
package main

import "github.com/githubnext/projections/packages/extractors/sdk-go/goorm"

func main() { goorm.Run(goorm.Default) }
