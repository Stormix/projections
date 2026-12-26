// Package api is the shop's HTTP API.
package api

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

// Routes is the API's router, which main mounts under /api.
func Routes(h *Handler) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Logger)
	r.Route("/items", func(r chi.Router) {
		r.Get("/", h.listItems)
		r.Get("/{id}", h.getItem)
		r.With(h.authenticate).Post("/", h.createItem)
	})
	r.Get("/forecast", h.forecast)
	r.With(h.authenticate).Post("/orders", h.createOrder)
	r.With(h.authenticate).Get("/orders/{id}", h.getOrder)
	return r
}
