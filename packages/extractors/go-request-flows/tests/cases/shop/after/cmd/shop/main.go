// Command shop serves the shop's HTTP API.
package main

import (
	"database/sql"
	"net/http"

	_ "github.com/lib/pq"

	"example.com/shop/internal/api"
	"example.com/shop/internal/cache"
	"example.com/shop/internal/payments"
	"example.com/shop/internal/store"
	"example.com/shop/internal/weather"
)

func main() {
	db, err := sql.Open("postgres", "postgres://localhost/shop")
	if err != nil {
		panic(err)
	}
	handler := &api.Handler{
		Items:    store.NewItems(db),
		Orders:   store.NewOrders(db),
		Cache:    cache.New("localhost:6379"),
		Weather:  weather.NewClient(http.DefaultClient),
		Payments: payments.NewClient(http.DefaultClient),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", health)
	mux.HandleFunc("GET /version", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("1.0.0"))
	})
	mux.Handle("/api/", http.StripPrefix("/api", api.Routes(handler)))
	http.ListenAndServe(":8080", mux)
}

func health(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusNoContent)
}
