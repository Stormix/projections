// Package payments charges orders through the payment provider.
package payments

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
)

const chargesURL = "https://api.payments.example/v1/charges"

// Client calls the payment provider.
type Client struct{ http *http.Client }

// NewClient calls the payment provider with client.
func NewClient(client *http.Client) *Client { return &Client{http: client} }

// Charge charges an order's total.
func (c *Client) Charge(ctx context.Context, order string, total int) error {
	body, err := json.Marshal(map[string]any{"order": order, "amount": total})
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, chargesURL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	response, err := c.http.Do(request)
	if err != nil {
		return err
	}
	return response.Body.Close()
}
