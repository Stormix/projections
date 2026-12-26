// Package chi registers routes with chi.
package chi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

// Router is the server's router.
func Router() http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Get("/", index)
	r.Route("/accounts", func(r chi.Router) {
		r.Get("/", list)
		r.Route("/{id}", func(r chi.Router) {
			r.Get("/", get)
			r.Delete("/", remove)
		})
	})
	r.Group(func(r chi.Router) {
		r.Use(auth)
		r.Post("/admin", admin)
	})
	r.Mount("/reports", reports())
	r.Method("PATCH", "/settings", http.HandlerFunc(settings))
	// The status router is one of two, each with its own middleware: a route on it is reached through both.
	public, internal := chi.NewRouter(), chi.NewRouter()
	public.Use(cors)
	internal.Use(auth)
	var status chi.Router = public
	if private {
		status = internal
	}
	status.With(noCache).Get("/live", live)
	r.Mount("/status", status)
	// A router an interface method returns is the one its implementation returns.
	internalRouter := chi.NewRouter()
	r.Mount("/internal", internalRouter)
	var source routerSource = service{router: internalRouter}
	source.Router().Get("/metrics", metrics)
	return r
}

type routerSource interface{ Router() chi.Router }

type service struct{ router chi.Router }

func (s service) Router() chi.Router { return s.router }

var private bool

func reports() chi.Router {
	r := chi.NewRouter()
	r.Get("/daily", daily)
	return r
}

func auth(next http.Handler) http.Handler    { return next }
func cors(next http.Handler) http.Handler    { return next }
func noCache(next http.Handler) http.Handler { return next }

func index(http.ResponseWriter, *http.Request)    {}
func list(http.ResponseWriter, *http.Request)     {}
func get(http.ResponseWriter, *http.Request)      {}
func remove(http.ResponseWriter, *http.Request)   {}
func admin(http.ResponseWriter, *http.Request)    {}
func daily(http.ResponseWriter, *http.Request)    {}
func settings(http.ResponseWriter, *http.Request) {}
func live(http.ResponseWriter, *http.Request)     {}
func metrics(http.ResponseWriter, *http.Request)  {}
