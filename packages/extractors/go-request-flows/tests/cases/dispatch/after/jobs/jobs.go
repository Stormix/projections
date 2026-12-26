// Package jobs runs jobs by kind: a dispatcher with more private callees than one component folds in.
package jobs

import (
	"fmt"
	"net/http"
)

// Register serves the jobs API on mux.
func Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /jobs/{kind}", run)
	mux.HandleFunc("GET /jobs/{id}", status)
}

func run(w http.ResponseWriter, r *http.Request) {
	switch r.PathValue("kind") {
	case "export":
		export()
	case "import":
		importAll()
	case "reindex":
		reindex()
	case "compact":
		compact()
	case "backup":
		backup()
	case "restore":
		restore()
	case "notify":
		notify()
	case "prune":
		prune()
	case "audit":
		audit()
	}
}

func export()    {}
func importAll() {}
func reindex()   {}
func compact()   {}
func backup()    {}
func restore()   {}
func notify()    {}
func prune()     {}
func audit()     {}

// status loads a job, retrying, and formats it: three private helpers folded into it.
func status(w http.ResponseWriter, r *http.Request) {
	fmt.Fprint(w, format(load(r.PathValue("id"))))
}

func load(id string) string { return retry(id) }

// retry is the helper the change adds.
func retry(id string) string { return id }

func format(job string) string { return "job " + job }
