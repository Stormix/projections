// Package files serves files, archiving each one it removes: a named handler and an inline one share the archive.
package files

import (
	"database/sql"
	"log"
	"net/http"

	"example.com/inline/features"
)

// Handler serves the files API.
type Handler struct{ db *sql.DB }

// Register serves the files API on mux.
func Register(mux *http.ServeMux, db *sql.DB) {
	h := &Handler{db: db}
	files = h
	mux.HandleFunc("DELETE /files/{id}", h.remove)
	mux.HandleFunc("POST /files/purge", purge)
}

var files *Handler

// purge is an inline handler kept in a package variable: it calls the archive, behind a flag, as remove does.
var purge = func(w http.ResponseWriter, r *http.Request) {
	if features.Enabled(r.Context(), "bulk-purge") {
		files.archive(r)
	}
}

func (h *Handler) remove(w http.ResponseWriter, r *http.Request) {
	h.archive(r)
}

// archive keeps a copy of a file before it goes.
func (h *Handler) archive(r *http.Request) {
	log.Printf("archive %s", r.PathValue("id"))
	h.db.ExecContext(r.Context(), "INSERT INTO archive (file) VALUES ($1)", r.PathValue("id"))
}
