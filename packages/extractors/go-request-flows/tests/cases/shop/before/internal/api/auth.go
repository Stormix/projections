package api

import "net/http"

// authenticate lets through only requests whose session the cache knows.
func (h *Handler) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := h.Cache.Lookup(r.Context(), "session:"+r.Header.Get("Authorization")); !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}
