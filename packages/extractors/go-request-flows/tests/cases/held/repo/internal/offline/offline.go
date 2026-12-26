// Package offline is a cache for an offline tool; the server never imports it.
package offline

import "database/sql"

// Cache reads cached responses from a database.
type Cache struct{ db *sql.DB }

// Get reads key.
func (c Cache) Get(key string) string {
	var value string
	_ = c.db.QueryRow("SELECT value FROM cache WHERE key = $1", key).Scan(&value)
	return value
}
