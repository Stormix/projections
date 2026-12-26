// Package publicapi is the core of the go-public-api built-in, public so a team composes its own conventions on top of
// it rather than fork it: the exported API of a Go module's importable packages, read with go/types, as api/v0.
//
// Analyze loads and type-checks the module once. Stages, each a named step, turn the analysis into declarations: the
// packages the API covers, their exported package-level declarations, the methods and fields of their types. Default
// is the built-in's composition; Run runs a composition as an extractor, so the built-in is Run(Default) and an
// extension is Run with stages of its own put before or after a named one, or one replaced.
package publicapi

import (
	"fmt"
	"go/token"
	"go/types"
	"path/filepath"
	"slices"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
	"github.com/githubnext/projections/packages/extractors/sdk-go/goprogram"
)

// Analysis is the loaded, type-checked program the stages read. An Analysis serves one Build.
type Analysis struct {
	// Program is the type-checked program: the packages the patterns matched, in `go list` order.
	Program *goprogram.Program
	used    bool
}

// Analyze loads and type-checks the packages patterns match in the module directory dir with the module's own go
// command (see goprogram.Load). visitors see each matched package's syntax and type information as it loads, for facts
// of an extension's own, such as doc comments.
func Analyze(dir string, patterns []string, visitors ...goprogram.Visitor) (*Analysis, error) {
	// Without visitors none is passed, so loading gathers no syntax facts no one reads.
	var visit goprogram.Visitor
	if len(visitors) > 0 {
		visit = goprogram.Visitors(visitors...)
	}
	program, err := goprogram.Load(dir, patterns, visit)
	if err != nil {
		return nil, err
	}
	return &Analysis{Program: program}, nil
}

// Declaration is one item of the API: a package, an exported package-level declaration, or a method or field of one.
// Its ID is `go:` and its import path for a package, the package's ID, a dot and the name for a declaration of it, and
// its type's ID, a dot and the name for a method or field.
type Declaration struct {
	ID string
	// Kind is the entity's kind: package, constant, variable, function, type, method or field.
	Kind  string
	Label string
	// Signature is the declaration as Go writes it, in the source's spelling.
	Signature string
	// Contract is the declaration's contract facts, which the api-compatibility comparator classifies changes by (see
	// Contract).
	Contract map[string]any
	// Data is more data an extension shows beside the signature and contract, which it can't replace.
	Data map[string]any
	// Package is the package it is in, and Object what it declares (nil for a package).
	Package *types.Package
	Object  types.Object
	// Parent is the ID of the declaration that contains it: its package, or its type's for a method or field; empty for
	// a package.
	Parent string
	// Position is where it is declared, its evidence; token.NoPos for none.
	Position token.Pos
}

// API is what stages share: the analysis they read and the declarations they draw.
type API struct {
	*Analysis
	Options Options
	// Metadata is more metadata of the extraction, beside its ecosystem and analysis.
	Metadata map[string]any
	// root is the module directory evidence is relative to.
	root         string
	declarations []*Declaration
	byID         map[string]*Declaration
}

// Add adds d, failing when a declaration with its ID is already there or its parent isn't.
func (a *API) Add(d *Declaration) error {
	if d.ID == "" || d.Kind == "" {
		return fmt.Errorf("a declaration needs an ID and a kind: %+v", *d)
	}
	if a.byID[d.ID] != nil {
		return fmt.Errorf("a declaration %s is already there", d.ID)
	}
	if d.Parent != "" && a.byID[d.Parent] == nil {
		return fmt.Errorf("declaration %s is in %s, which isn't there", d.ID, d.Parent)
	}
	a.declarations = append(a.declarations, d)
	a.byID[d.ID] = d
	return nil
}

// Declaration is the declaration with the ID id, or nil.
func (a *API) Declaration(id string) *Declaration { return a.byID[id] }

// Declarations are the declarations, in the order stages added them.
func (a *API) Declarations() []*Declaration { return slices.Clone(a.declarations) }

// Packages are the declarations of the packages the API covers, in the order stages added them.
func (a *API) Packages() []*Declaration {
	var packages []*Declaration
	for _, d := range a.declarations {
		if d.Kind == KindPackage {
			packages = append(packages, d)
		}
	}
	return packages
}

// Remove removes the declaration with the ID id and every declaration in it, such as a package's or a type's methods.
// Without one, it removes nothing.
func (a *API) Remove(id string) {
	if a.byID[id] == nil {
		return
	}
	removed := map[string]bool{id: true}
	kept := a.declarations[:0]
	for _, d := range a.declarations {
		// A declaration follows its parent, so its parent's removal is known by then.
		if removed[d.ID] || removed[d.Parent] {
			removed[d.ID] = true
			delete(a.byID, d.ID)
			continue
		}
		kept = append(kept, d)
	}
	a.declarations = kept
}

// Evidence is the evidence for a position: its file relative to the module directory, or none outside it.
func (a *API) Evidence(position token.Pos) []extractor.Evidence {
	if !position.IsValid() {
		return nil
	}
	location := a.Program.Fset.Position(position)
	relative, err := filepath.Rel(a.root, location.Filename)
	if err != nil || strings.HasPrefix(relative, "..") {
		return nil
	}
	return []extractor.Evidence{{Kind: "source", Source: filepath.ToSlash(relative), Location: &extractor.Location{Line: location.Line}}}
}
