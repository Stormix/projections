package api

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"

	"example.com/shop/internal/cache"
	"example.com/shop/internal/payments"
	"example.com/shop/internal/store"
	"example.com/shop/internal/weather"
)

// Handler serves the API's routes.
type Handler struct {
	Items    store.Items
	Orders   *store.Orders
	Cache    *cache.Cache
	Weather  *weather.Client
	Payments *payments.Client
}

func (h *Handler) listItems(w http.ResponseWriter, r *http.Request) {
	if cached, ok := h.Cache.Lookup(r.Context(), "items"); ok {
		w.Write([]byte(cached))
		return
	}
	items, err := h.Items.List(r.Context())
	respond(w, items, err)
}

func (h *Handler) getItem(w http.ResponseWriter, r *http.Request) {
	item, err := h.Items.Get(r.Context(), chi.URLParam(r, "id"))
	respond(w, item, err)
}

func (h *Handler) createItem(w http.ResponseWriter, r *http.Request) {
	var item store.Item
	if err := json.NewDecoder(r.Body).Decode(&item); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	respond(w, item, h.Items.Create(r.Context(), item))
}

func (h *Handler) forecast(w http.ResponseWriter, r *http.Request) {
	forecast, err := h.Weather.Forecast(r.Context(), r.URL.Query().Get("city"))
	respond(w, forecast, err)
}

func (h *Handler) createOrder(w http.ResponseWriter, r *http.Request) {
	var order store.Order
	if err := json.NewDecoder(r.Body).Decode(&order); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if err := h.Payments.Charge(r.Context(), order.ID, order.Total); err != nil {
		http.Error(w, err.Error(), http.StatusPaymentRequired)
		return
	}
	respond(w, order, h.Orders.Place(r.Context(), order))
}

func (h *Handler) getOrder(w http.ResponseWriter, r *http.Request) {
	order, err := h.Orders.Get(r.Context(), chi.URLParam(r, "id"))
	respond(w, order, err)
}

func respond(w http.ResponseWriter, value any, err error) {
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	json.NewEncoder(w).Encode(value)
}
