// Package wiring builds the handlers and hands them to the server package in a struct literal.
package wiring

import (
	"database/sql"
	"net/http"

	"example.com/held/internal/audit"
	"example.com/held/internal/gateway"
	"example.com/held/internal/memcache"
	"example.com/held/internal/reports"
	"example.com/held/internal/server"
)

// Serve wires the handlers and serves them.
func Serve() error {
	db, err := sql.Open("postgres", "")
	if err != nil {
		return err
	}
	server.Legacy = http.HandlerFunc(gone)
	routes := server.Routes{
		Hosted: &gateway.Gateway{Reports: reports.New(db), Audit: audit.New(db).Record, Cache: memcache.New()},
		Health: func(w http.ResponseWriter, r *http.Request) {
			h, err := reports.NewChecked(db)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			h.ServeHTTP(w, r)
		},
		// Building the status handler only to check it can start serves nothing: its writes aren't this route's.
		Ready: func(w http.ResponseWriter, r *http.Request) {
			if _, err := reports.NewChecked(db); err != nil {
				http.Error(w, err.Error(), http.StatusServiceUnavailable)
			}
		},
		AuthenticateToken: audit.Authenticate,
	}
	return http.ListenAndServe(":8080", server.Mux(routes))
}

func gone(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusGone) }
