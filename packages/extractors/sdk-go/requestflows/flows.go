// Package requestflows is the core of the go-request-flows built-in, public so
// a team can compose its own conventions on top of it rather than fork it.
//
// The core (Analyze) loads and type-checks a module, summarizes every function
// it declares (calls, including through fields, results, parameters and
// function variables; sinks; flag checks), settles the routes net/http, chi,
// gorilla/mux, gin, echo and fiber register, and gathers the convention facts
// teams encode conventions in (Facts: constants in case lists and == tests, map
// and table membership, struct-field values). Stages then turn the analysis
// into an architecture/v0 extraction, and Default is the built-in's
// composition of them. An extension is a custom extractor that runs Run with
// Default plus stages of its own (see the package example and README.md).
//
// The graph is of direct relationships, never of paths: routes call their
// handlers and middleware, functions call functions, read and write storage,
// call outside services and are gated by feature flags. A function with one
// caller in its own package is folded into that caller, so a private chain is
// one component; every other function a route reaches is drawn, inside a
// boundary for its package. A change to one function's calls is then one
// changed relationship, however many routes reach it; what each route reaches
// is derived in metadata.reaches. Routes sharing their leading path segments
// are grouped in a boundary of their own.
package requestflows

import (
	"go/ast"
	"go/types"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/goprogram"
)

// flows is the core's state, filled as packages are visited and settled by Analyze.
type flows struct {
	program *goprogram.Program
	funcs   map[*types.Func]*fnFacts
	// order is the summarized functions in the order they were seen, for a deterministic traversal.
	order       []*types.Func
	sinks       map[string]*sink
	named_      []*types.Named
	implemented map[*types.Func][]*types.Func
	reaches     map[*types.Func]map[string]bool
	// hosts and services are the URL hosts and gRPC services each package's strings name.
	hosts    map[string]map[string]bool
	services map[string]map[string]bool
	drivers  map[string]bool
	sqlName  string

	vars            map[*types.Var]*alias
	results         map[resultKey]*alias
	defaultServeMux *alias
	routers         []*router
	registrations   []*registration
	mounts          []mount
	uses            []use
	dispatched      []dispatch
	orphans         []orphan
	aliases         []*alias
	// limitations are what this extraction leaves out, beyond the extractor's own (see mountings).
	limitations []string
	// params are the parameters of the module's declared functions, which are holders when of a kept type.
	params map[*types.Var]bool
	// literals are the route and middleware literals, once holders are resolved (see resolveHeld).
	literals []*fnFacts
	// held is every value the module stores in each holder (see held.go).
	held map[holder][]heldValue
	// imports are the module packages each module package imports; mains the main packages; registering the packages
	// that register routes; and scope, once set, the packages interface calls may resolve into (see limitScope).
	imports     map[string][]string
	mains       map[string]bool
	registering map[string]bool
	scope       map[string]bool
	// facts are the convention facts (see facts.go), and goroutines the summaries of the goroutine literals they hold.
	facts      Facts
	goroutines []*fnFacts
}

func newFlows() *flows {
	return &flows{
		funcs: map[*types.Func]*fnFacts{}, sinks: map[string]*sink{}, implemented: map[*types.Func][]*types.Func{},
		hosts: map[string]map[string]bool{}, services: map[string]map[string]bool{}, drivers: map[string]bool{},
		vars: map[*types.Var]*alias{}, results: map[resultKey]*alias{}, held: map[holder][]heldValue{},
		imports: map[string][]string{}, mains: map[string]bool{}, registering: map[string]bool{},
		params: map[*types.Var]bool{},
	}
}

// visit summarizes one package's functions and walks it for routes. Test support is skipped (see testSupport).
func (f *flows) visit(pkg *types.Package, files []*ast.File, info *types.Info) {
	if testSupport(pkg) {
		return
	}
	for _, imported := range pkg.Imports() {
		if f.program.Matched[imported.Path()] {
			f.imports[pkg.Path()] = append(f.imports[pkg.Path()], imported.Path())
		}
	}
	if pkg.Name() == "main" {
		f.mains[pkg.Path()] = true
	}
	hosts, services := map[string]bool{}, map[string]bool{}
	for _, file := range files {
		for _, spec := range file.Imports {
			path := strings.Trim(spec.Path.Value, "\"`")
			if system, ok := sqlDriverSystem(path); ok {
				f.drivers[system] = true
			}
		}
		ast.Inspect(file, func(node ast.Node) bool {
			if lit, ok := node.(*ast.BasicLit); ok {
				if tv, ok := info.Types[lit]; ok && tv.Value != nil {
					if text, ok := stringValue(tv); ok {
						if host := urlHost(text); host != "" {
							hosts[host] = true
						}
						if service := grpcService(text); service != "" {
							services[service] = true
						}
					}
				}
			}
			return true
		})
	}
	f.hosts[pkg.Path()], f.services[pkg.Path()] = hosts, services
	for _, name := range pkg.Scope().Names() {
		if typeName, ok := pkg.Scope().Lookup(name).(*types.TypeName); ok && !typeName.IsAlias() {
			if named, ok := typeName.Type().(*types.Named); ok && named.TypeParams().Len() == 0 && !types.IsInterface(named) {
				f.named_ = append(f.named_, named)
			}
		}
	}
	f.recordParams(files, info)
	for _, file := range files {
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil {
				continue
			}
			obj, ok := info.Defs[fn.Name].(*types.Func)
			if !ok {
				continue
			}
			facts := newFacts(obj, pkg, f.program.Fset.Position(fn.Name.Pos()))
			facts.implementationDigest = implementationDigest(fn.Body)
			f.summarize(info, fn.Body, facts)
			f.funcs[obj] = facts
			f.order = append(f.order, obj)
		}
	}
	walker := &routes{f: f, pkg: pkg, info: info, calls: map[*ast.CallExpr]*alias{},
		routes: map[*ast.CallExpr]*gorillaBuilder{}, assigned: map[*types.Var][]ast.Expr{}, resulted: map[*types.Var][]holder{},
		routeVars: map[*types.Var]*gorillaBuilder{}}
	registered := len(f.registrations)
	walker.walkPackage(files)
	if len(f.registrations) > registered {
		f.registering[pkg.Path()] = true
	}
}

func stringValue(tv types.TypeAndValue) (string, bool) {
	text := tv.Value.ExactString()
	if len(text) < 2 || text[0] != '"' {
		return "", false
	}
	return strings.Trim(tv.Value.String(), "\""), true
}
