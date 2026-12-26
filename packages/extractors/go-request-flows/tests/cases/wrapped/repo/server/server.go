// Package server registers the routes: one through a wrapper given its middleware and handler as parameters, and one
// built through a local function variable.
package server

import (
	"database/sql"
	"net/http"

	"example.com/wrapped/audit"
	"example.com/wrapped/mcp"
	"example.com/wrapped/reports"
	"example.com/wrapped/routes"
)

// Checker says whether a request may reach the protocol endpoint.
type Checker struct{ open bool }

// Allowed reports whether r may pass.
func (c *Checker) Allowed(r *http.Request) bool { return c.open }

// Mux registers the routes.
func Mux(db *sql.DB, cached bool) (*http.ServeMux, error) {
	wired := routes.Routes{Auth: audit.Authenticate, ClientMCP: mcp.Wrap}
	mux := http.NewServeMux()
	client := wired.ClientMCP(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		db.ExecContext(r.Context(), "INSERT INTO calls (path) VALUES ($1)", r.URL.Path)
	}))
	mux.Handle("/mcp", withAuth(&Checker{}, wired.Auth, client))
	h, err := reportsHandler(db, cached)
	if err != nil {
		return nil, err
	}
	mux.Handle("GET /reports", h)
	// A handler a function returns by forwarding a constructor's two results.
	receiver, err := receiverHandler(db)
	if err != nil {
		return nil, err
	}
	mux.Handle("POST /receive", receiver)
	// A function forwarding a constructor's (http.Handler, error), and one returning its named results bare.
	forwardedReports, err := forwardedHandler(db)
	if err != nil {
		return nil, err
	}
	mux.Handle("GET /forwarded", forwardedReports)
	named, err := namedHandler(db)
	if err != nil {
		return nil, err
	}
	mux.Handle("GET /named", named)
	// A closure that serves with what a constructor it holds in a local returns.
	mux.HandleFunc("GET /preview", func(w http.ResponseWriter, r *http.Request) {
		build := reports.NewCached
		preview, err := build(db)
		if err == nil {
			preview.ServeHTTP(w, r)
		}
	})
	return mux, nil
}

// withAuth checks a request, then serves it through auth and next.
func withAuth(check *Checker, auth func(http.Handler) http.Handler, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !check.Allowed(r) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		auth(next).ServeHTTP(w, r)
	})
}

// reportsHandler builds the reports handler with whichever constructor the configuration chooses.
func reportsHandler(db *sql.DB, cached bool) (http.Handler, error) {
	newHandler := reports.New
	if cached {
		newHandler = reports.NewCached
	}
	h, err := newHandler(db)
	if err != nil {
		return nil, err
	}
	return h, nil
}

// receiverHandler returns the receiver as an http.Handler, forwarding its constructor's results.
func receiverHandler(db *sql.DB) (http.Handler, error) {
	return reports.NewReceiver(db)
}

// forwardedHandler forwards the reports constructor's results.
func forwardedHandler(db *sql.DB) (http.Handler, error) {
	return reports.New(db)
}

// namedHandler sets its named results and returns them bare.
func namedHandler(db *sql.DB) (h http.Handler, err error) {
	h, err = reports.NewCached(db)
	return
}
