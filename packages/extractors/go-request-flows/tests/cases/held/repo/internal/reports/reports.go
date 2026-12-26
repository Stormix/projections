// Package reports builds handlers its callers see only as http.Handler.
package reports

import (
	"database/sql"
	"net/http"
)

type handler struct{ db *sql.DB }

// New builds the reports handler.
func New(db *sql.DB) http.Handler { return &handler{db: db} }

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rows, err := h.db.QueryContext(r.Context(), "SELECT id FROM reports")
	if err == nil {
		rows.Close()
	}
}

type status struct{ db *sql.DB }

// NewChecked builds a handler that may fail to start.
func NewChecked(db *sql.DB) (http.Handler, error) { return &status{db: db}, nil }

func (s *status) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	_, _ = s.db.ExecContext(r.Context(), "UPDATE status SET seen = now()")
}
