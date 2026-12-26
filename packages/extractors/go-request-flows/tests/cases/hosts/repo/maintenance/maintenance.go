// Package maintenance warms the sidecar with another HTTP client; no route reaches it.
package maintenance

import "github.com/go-resty/resty/v2"

// Warm asks the sidecar to warm its cache.
func Warm() error {
	_, err := resty.New().R().Get("http://localhost:9000/warm")
	return err
}
