// Command flags is an example extractor written with the Go SDK: each flags.txt in the project declares one flag per
// line. Name it in a projection definition with its sources, so a change to it is recognized:
//
//	{"id": "flags", "extractor": {"command": ["go", "run", "./tools/flags"], "sources": ["tools/flags"]}, "renderer": "graph"}
package main

import (
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

func main() {
	extractor.Run(extract)
}

func extract(request *extractor.Request) (extractor.Extraction, error) {
	root, err := request.Root()
	if err != nil {
		return extractor.Extraction{}, err
	}
	// The projection describes the flags files: a revision without any extracts as absent, not as empty.
	if present, err := request.SubjectMatches("**/flags.txt"); err != nil || !present {
		return extractor.Extraction{}, err
	}
	files, err := request.Files()
	if err != nil {
		return extractor.Extraction{}, err
	}
	var extraction extractor.Extraction
	// A flag declared in several files, or several times, is one entity with evidence for each declaration, and one
	// relationship per file that declares it.
	flags := map[string]int{}
	declared := map[string]bool{}
	for _, file := range files {
		if path.Base(file) != "flags.txt" {
			continue
		}
		text, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(file)))
		if err != nil {
			return extractor.Extraction{}, err
		}
		owner := "file:" + file
		extraction.Entities = append(extraction.Entities, extractor.Entity{ID: owner, Kind: "file", Label: file})
		for number, line := range strings.Split(string(text), "\n") {
			flag := strings.TrimSpace(line)
			if flag == "" {
				continue
			}
			id := "flag:" + flag
			evidence := extractor.Evidence{Kind: "file", Source: file, Location: &extractor.Location{Line: number + 1}}
			if index, ok := flags[id]; ok {
				extraction.Entities[index].Evidence = append(extraction.Entities[index].Evidence, evidence)
			} else {
				flags[id] = len(extraction.Entities)
				extraction.Entities = append(extraction.Entities, extractor.Entity{
					ID: id, Kind: "flag", Label: flag, Evidence: []extractor.Evidence{evidence},
				})
			}
			relationship := "declares:" + file + ">" + flag
			if !declared[relationship] {
				declared[relationship] = true
				extraction.Relationships = append(extraction.Relationships, extractor.Relationship{
					ID: relationship, Kind: "declares", From: owner, To: id,
				})
			}
		}
	}
	return extraction, nil
}
