// Package sync copies inventory from an outside API to a sidecar on this machine, in one handler.
package sync

import (
	"net/http"
	"net/url"
)

// Register serves the sync endpoint on mux.
func Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /sync", syncInventory)
	mux.HandleFunc("POST /hooks", registerHook)
	mux.HandleFunc("GET /prices", prices)
}

// syncInventory calls two hosts: each call reaches the host its own URL names.
func syncInventory(w http.ResponseWriter, r *http.Request) {
	resp, err := http.Get("https://inventory.example.com/items")
	if err != nil {
		return
	}
	defer resp.Body.Close()
	http.Post("http://localhost:9000/cache", "application/json", resp.Body)
}

// registerHook posts a callback URL in its form: only the URL it posts to is a dependency.
func registerHook(w http.ResponseWriter, r *http.Request) {
	http.PostForm("https://hooks.example.com/register", url.Values{"callback": {"https://callback.example.org/done"}})
}

// prices sends a request it builds: the host is the request's URL's, not the one a header names.
func prices(w http.ResponseWriter, r *http.Request) {
	req, err := http.NewRequest("GET", "https://pricing.example.com/quote", nil)
	if err != nil {
		return
	}
	req.Header.Set("Referer", "https://docs.example.net/")
	http.DefaultClient.Do(req)
}
