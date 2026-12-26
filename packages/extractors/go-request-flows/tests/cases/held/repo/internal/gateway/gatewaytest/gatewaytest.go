// Package gatewaytest is test support: a cache for tests, never one a request reaches.
package gatewaytest

// Cache answers every key with the same value.
type Cache struct{ Value string }

// Get returns the value.
func (c Cache) Get(string) string { return c.Value }
