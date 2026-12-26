// Package checkout serves checkout, its new flow behind a flag.
package checkout

import (
	"net/http"

	"example.com/flags/auth"
	"example.com/flags/features"
	"example.com/flags/rollout"
)

var (
	flags    = &rollout.Flags{}
	accounts = auth.New(nil)
)

// Register serves checkout on mux.
func Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /checkout", checkout)
	mux.HandleFunc("POST /login", login)
	mux.HandleFunc("GET /landing", landing)
}

func checkout(w http.ResponseWriter, r *http.Request) {
	if features.Enabled(r.Context(), "express-checkout") {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	w.WriteHeader(http.StatusOK)
}

// login checks the service's own flags: through its flag type, and through a rollout function behind a method.
func login(w http.ResponseWriter, r *http.Request) {
	if flags.Enabled(r.Context(), "receipts-v2", "checkout") && accounts.Passkeys(r.Context(), 7) {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	w.WriteHeader(http.StatusOK)
}

// landing serves the experiment's variant: its key is computed, so no flag is named.
func landing(w http.ResponseWriter, r *http.Request) {
	w.Write([]byte(features.Variant(r.Context(), r.URL.Path)))
}
