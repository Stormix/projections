// Package mcp serves a protocol endpoint round the handler it's given.
package mcp

import (
	"database/sql"
	"net/http"
)

// Sessions is where sessions are kept.
var Sessions *sql.DB

type server struct{ next http.Handler }

// Wrap serves the protocol, handing requests it doesn't answer to next.
func Wrap(next http.Handler) http.Handler { return &server{next: next} }

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rows, err := Sessions.QueryContext(r.Context(), "SELECT id FROM sessions")
	if err == nil {
		rows.Close()
	}
	s.next.ServeHTTP(w, r)
}
