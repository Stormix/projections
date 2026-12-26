// Package gateway dispatches to the handlers and functions it holds.
package gateway

import (
	"context"
	"net/http"
)

// Cache looks up a cached response.
type Cache interface {
	Get(key string) string
}

// Gateway records each request, then serves it from Cache or with Reports.
type Gateway struct {
	Reports http.Handler
	Audit   func(ctx context.Context, event string) error
	Cache   Cache
}

func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	_ = g.Audit(r.Context(), "hosted")
	if g.Cache.Get(r.URL.Path) != "" {
		return
	}
	g.Reports.ServeHTTP(w, r)
}
