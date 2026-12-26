// Package nethttp registers routes with net/http's ServeMux.
package nethttp

import "net/http"

func init() {
	http.HandleFunc("/legacy", legacy)
}

// Serve registers the API on a mux, and the status mux below /v2.
func Serve() {
	mux := http.NewServeMux()
	register(mux)
	v2 := http.NewServeMux()
	v2.HandleFunc("GET /status", status)
	mux.Handle("/v2/", http.StripPrefix("/v2", v2))
	// Middleware wrapped round a mounted mux runs before each of its routes.
	admin := http.NewServeMux()
	admin.HandleFunc("GET /users", adminUsers)
	mux.Handle("/admin/", requireAdmin(http.StripPrefix("/admin", admin)))
	// A mux mounted for one method serves only its routes that method reaches.
	ops := http.NewServeMux()
	ops.HandleFunc("GET /uptime", uptime)
	ops.HandleFunc("/ping", ping)
	ops.HandleFunc("POST /restart", restart)
	mux.Handle("GET /ops/", http.StripPrefix("/ops", ops))
	// The stripped mux kept in a variable before it is mounted.
	billing := http.NewServeMux()
	billing.HandleFunc("GET /invoices", invoices)
	stripped := http.StripPrefix("/billing", billing)
	mux.Handle("/billing/", stripped)
	// A HEAD-only mount: the child's GET route answers HEAD there, as ServeMux serves HEAD through GET.
	probe := http.NewServeMux()
	probe.HandleFunc("GET /ready", ready)
	mux.Handle("HEAD /probe/", http.StripPrefix("/probe", probe))
	// A mux mounted without StripPrefix: only its routes whose paths fall under the mount's pattern are reachable.
	legacyAPI := http.NewServeMux()
	legacyAPI.HandleFunc("GET /status", legacyStatus)
	legacyAPI.HandleFunc("GET /legacy/health", legacyHealth)
	mux.Handle("/legacy/", legacyAPI)
	// A method value of an interface handles with the module types that implement it.
	var service itemService = items{}
	mux.HandleFunc("GET /items", service.List)
	http.ListenAndServe(":8080", mux)
}

func register(mux *http.ServeMux) {
	mux.HandleFunc("GET /users/{id}", getUser)
	mux.Handle("POST /users", http.HandlerFunc(createUser))
	mux.Handle("GET /files/", files{})
}

type itemService interface {
	List(http.ResponseWriter, *http.Request)
}

type items struct{}

func (items) List(http.ResponseWriter, *http.Request) {}

type files struct{}

func (files) ServeHTTP(http.ResponseWriter, *http.Request) {}

func requireAdmin(next http.Handler) http.Handler { return next }

func adminUsers(http.ResponseWriter, *http.Request) {}
func legacy(http.ResponseWriter, *http.Request)     {}
func status(http.ResponseWriter, *http.Request)     {}
func getUser(http.ResponseWriter, *http.Request)    {}
func createUser(http.ResponseWriter, *http.Request) {}

func uptime(http.ResponseWriter, *http.Request)       {}
func ping(http.ResponseWriter, *http.Request)         {}
func restart(http.ResponseWriter, *http.Request)      {}
func invoices(http.ResponseWriter, *http.Request)     {}
func ready(http.ResponseWriter, *http.Request)        {}
func legacyStatus(http.ResponseWriter, *http.Request) {}
func legacyHealth(http.ResponseWriter, *http.Request) {}
