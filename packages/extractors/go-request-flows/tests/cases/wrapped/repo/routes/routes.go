// Package routes holds the middleware the server is wired with.
package routes

import "net/http"

// Routes is the middleware the wiring chooses.
type Routes struct {
	Auth      func(http.Handler) http.Handler
	ClientMCP func(http.Handler) http.Handler
}
