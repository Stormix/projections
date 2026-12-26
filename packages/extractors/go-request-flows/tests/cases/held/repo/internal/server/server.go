// Package server registers the routes. What serves them is built in the wiring package, which imports this one, so
// it is visited after it.
package server

import "net/http"

// Routes holds the handlers the wiring package builds.
type Routes struct {
	Hosted            http.Handler
	Health            http.HandlerFunc
	Ready             http.HandlerFunc
	AuthenticateToken func(http.Handler) http.Handler
}

// Legacy is set by the wiring package.
var Legacy http.Handler

// Mux registers the routes.
func Mux(routes Routes) *http.ServeMux {
	mux := http.NewServeMux()
	mux.Handle("/hosted/", routes.Hosted)
	mux.Handle("/private/", routes.AuthenticateToken(routes.Hosted))
	mux.Handle("GET /health", routes.Health)
	mux.Handle("GET /ready", routes.Ready)
	mux.Handle("/legacy", Legacy)
	return mux
}
