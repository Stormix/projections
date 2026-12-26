package requestflows

// The core: a loaded module's functions, calls, sinks, routes and convention facts, typed.

import (
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/goprogram"
)

// Analysis is the core of a module: everything stages draw from. It is read-only to stages, except for MarkFlagCheck,
// and serves one Build: analyze the module again for another composition.
type Analysis struct {
	f *flows
	// used is whether a Build has used it, and flagsFollowed whether the Flags stage has run.
	used, flagsFollowed bool
	// routes are the settled routes, once Routes asks for them.
	routes []*route
	routed bool
}

// Analyze loads and type-checks the packages patterns match in dir with the module's own go command, and analyzes
// them: every declared function's summary, the routes, the sinks each function reaches and the convention facts.
// visitors, when given, see each matched package's syntax too, for facts of an extension's own.
func Analyze(dir string, patterns []string, visitors ...goprogram.Visitor) (*Analysis, error) {
	f := newFlows()
	visit := func(program *goprogram.Program, pkg *types.Package, files []*ast.File, info *types.Info) {
		f.program = program
		f.visit(pkg, files, info)
		f.facts.visit(program, pkg, files, info, func(lit *ast.FuncLit) *fnFacts {
			facts := newFacts(nil, pkg, program.Fset.Position(lit.Pos()))
			facts.node = lit
			f.summarize(info, lit.Body, facts)
			f.goroutines = append(f.goroutines, facts)
			return facts
		})
	}
	program, err := goprogram.Load(dir, patterns, goprogram.Visitors(append([]goprogram.Visitor{visit}, visitors...)...))
	if err != nil {
		return nil, err
	}
	f.program = program
	f.limitScope()
	f.resolveHeld()
	f.resolveSQL()
	f.reach()
	f.settle()
	return &Analysis{f: f}, nil
}

// Program is the loaded, type-checked program.
func (a *Analysis) Program() *goprogram.Program { return a.f.program }

// Module is the module path of the matched packages, when `go list` names one.
func (a *Analysis) Module() string { return a.f.program.Module }

// Functions are the functions the matched packages declare with a body, in the order they were loaded.
func (a *Analysis) Functions() []*types.Func { return append([]*types.Func(nil), a.f.order...) }

// Declared reports whether fn is a function the matched packages declare (one of Functions).
func (a *Analysis) Declared(fn *types.Func) bool { return a.f.funcs[fn] != nil }

// Callees are the module functions fn calls or refers to: statically, through an interface (each module type that
// implements it), and through a struct field, a package variable, a parameter, a function-typed local or a
// constructor's result, to every module function stored, passed or returned there. Sorted by full name.
func (a *Analysis) Callees(fn *types.Func) []*types.Func {
	facts := a.f.funcs[fn]
	if facts == nil {
		return nil
	}
	return a.f.callees(facts)
}

// Position is where fn is declared, or the zero position for a function the module doesn't declare.
func (a *Analysis) Position(fn *types.Func) token.Position {
	facts := a.f.funcs[fn]
	if facts == nil {
		return token.Position{}
	}
	return token.Position{Filename: facts.file, Line: facts.line}
}

// Function is the function the module declares by name: relative to the module, as FunctionName spells it
// (`internal/flags.(*Flags).Enabled`, `internal/flags.Enabled`), or by its full name.
func (a *Analysis) Function(name string) (*types.Func, error) {
	for _, fn := range a.f.order {
		if FunctionName(fn, a.f.program.Module) == name || fn.FullName() == name {
			return fn, nil
		}
	}
	return nil, fmt.Errorf("the module declares no function %s: name it relative to the module %s, as "+
		"internal/flags.(*Flags).Enabled for a method or internal/flags.Enabled for a function, in a package the patterns match",
		name, a.f.program.Module)
}

// Type is the named type the module declares by name, relative to the module (`internal/rpc.Request`) or
// by its full import path.
func (a *Analysis) Type(name string) (*types.Named, error) {
	dot := strings.LastIndex(name, ".")
	if dot > 0 {
		pkg, typeName := name[:dot], name[dot+1:]
		for _, p := range a.f.program.Packages {
			if p.Path() != pkg && p.Path() != a.f.program.Module+"/"+pkg {
				continue
			}
			if declared, ok := p.Scope().Lookup(typeName).(*types.TypeName); ok {
				if named, ok := declared.Type().(*types.Named); ok {
					return named, nil
				}
			}
		}
	}
	return nil, fmt.Errorf("the module declares no type %s: name it relative to the module %s, as internal/rpc.Request, "+
		"in a package the patterns match", name, a.f.program.Module)
}

// Field is the field a struct type the module declares has by name: typeName as Type names it, and field its name.
// A convention matches an Expression's Field against it.
func (a *Analysis) Field(typeName, field string) (*types.Var, error) {
	named, err := a.Type(typeName)
	if err != nil {
		return nil, err
	}
	if structure, ok := named.Underlying().(*types.Struct); ok {
		if found := fieldNamed(structure, field); found != nil {
			return found, nil
		}
	}
	return nil, fmt.Errorf("%s has no field %s", typeName, field)
}

// FunctionName is a function's name relative to its module: `internal/flags.(*Flags).Enabled` for a method with a
// pointer receiver, `internal/flags.Flags.Enabled` for one with a value receiver, and `internal/flags.Enabled` for a
// function. A function of the module's root package keeps its full import path.
func FunctionName(fn *types.Func, module string) string { return flagCheckName(fn, module) }

// Sink is a place flows leave the module: a database, cache, queue, outside service or the like.
type Sink struct {
	// Kind is what it is (database, cache, queue, service, …), and System which one (PostgreSQL, Redis, …).
	Kind, System string
}

// SinkUse is how a function uses a sink directly: whether it reads, writes or only calls it, and with which client
// libraries.
type SinkUse struct {
	Sink                Sink
	Reads, Writes, Call bool
	Clients             []string
}

// Sinks are the sinks fn uses directly, sorted by kind and system.
func (a *Analysis) Sinks(fn *types.Func) []SinkUse {
	facts := a.f.funcs[fn]
	if facts == nil {
		return nil
	}
	var out []SinkUse
	for _, key := range sortedKeys(facts.sinks) {
		s := a.f.sinks[key]
		uses := facts.access[key]
		out = append(out, SinkUse{Sink: Sink{Kind: s.kind, System: a.f.system(s)}, Reads: uses[accessReads], Writes: uses[accessWrites],
			Call: uses[accessCalls], Clients: sortedKeys(facts.clients[key])})
	}
	return out
}

// Reaches are the sinks fn reaches through any chain of calls, by system, sorted.
func (a *Analysis) Reaches(fn *types.Func) []string {
	facts := a.f.funcs[fn]
	if facts == nil {
		return nil
	}
	return a.f.systems(a.f.reachedBy(facts))
}

// MarkFlagCheck makes fn a feature-flag check for the module's own flag system: its first string parameter is the
// flag's key, so a function passing a constant there (directly, or through the module's own wrappers) is gated by that
// flag, with provider as the flag's provider. It fails for a function the module doesn't declare, one without a string
// parameter, and once the Flags stage, which follows the wrappers, has run.
func (a *Analysis) MarkFlagCheck(fn *types.Func, provider string) error {
	if a.flagsFollowed {
		return fmt.Errorf("%s was marked a flag check after the flags stage: put the stage that marks it before requestflows.StageFlags", fn.FullName())
	}
	facts := a.f.funcs[fn]
	if facts == nil {
		return fmt.Errorf("%s isn't a function the module declares, so it can't be a flag check", fn.FullName())
	}
	index := flagKeyParam(fn)
	if index < 0 {
		return fmt.Errorf("%s has no string parameter to take a flag's key", fn.FullName())
	}
	facts.flagParams[index] = provider
	return nil
}

// Facts are the convention facts the module's syntax holds (see Facts).
func (a *Analysis) Facts() *Facts { return &a.f.facts }

// Limitations are what this analysis left out, beyond what the core always does (a router reached too many ways).
func (a *Analysis) Limitations() []string { return unique(a.f.limitations) }

// systems names the sinks of keys, sorted and once each.
func (f *flows) systems(keys map[string]bool) []string {
	var systems []string
	for key := range keys {
		systems = append(systems, f.system(f.sinks[key]))
	}
	return unique(systems)
}
