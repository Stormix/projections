// Package memcache is the cache the server links: a sidecar on this machine, reached over HTTP. Warming it calls an
// outside service no route reaches, which a read from the sidecar must not borrow the name of.
package memcache

import (
	"io"
	"net/http"
	"strings"
)

// Cache reads through the sidecar.
type Cache struct{ client *http.Client }

// New makes a cache.
func New() *Cache { return &Cache{client: http.DefaultClient} }

// Get reads key from the sidecar.
func (c *Cache) Get(key string) string {
	response, err := c.client.Get("http://127.0.0.1:11211/" + key)
	if err != nil {
		return ""
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	return string(body)
}

// Warm asks the warming service to fill key.
func (c *Cache) Warm(key string) error {
	_, err := c.client.Post("https://warmer.example.com/keys", "text/plain", strings.NewReader(key))
	return err
}
