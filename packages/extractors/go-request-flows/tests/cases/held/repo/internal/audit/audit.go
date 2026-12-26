// Package audit records events and authenticates requests.
package audit

import (
	"context"
	"database/sql"
	"net/http"
)

// Log records events in the database.
type Log struct{ db *sql.DB }

// New makes a log.
func New(db *sql.DB) *Log { return &Log{db: db} }

// Record writes an event.
func (l *Log) Record(ctx context.Context, event string) error {
	_, err := l.db.ExecContext(ctx, "INSERT INTO audit (event) VALUES ($1)", event)
	return err
}

// Authenticate rejects a request without credentials.
func Authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}
