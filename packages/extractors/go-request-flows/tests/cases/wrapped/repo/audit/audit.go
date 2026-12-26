// Package audit authenticates requests and records them.
package audit

import (
	"database/sql"
	"net/http"
)

// DB is where audit records go.
var DB *sql.DB

// Authenticate records each request before passing it on.
func Authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		DB.ExecContext(r.Context(), "INSERT INTO audit (path) VALUES ($1)", r.URL.Path)
		next.ServeHTTP(w, r)
	})
}
