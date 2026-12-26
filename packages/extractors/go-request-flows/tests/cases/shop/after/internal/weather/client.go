// Package weather reads forecasts from the weather service.
package weather

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
)

const baseURL = "https://api.weather.example/v2"

// Client calls the weather service.
type Client struct{ http *http.Client }

// NewClient calls the weather service with client.
func NewClient(client *http.Client) *Client { return &Client{http: client} }

// Forecast is a city's forecast.
type Forecast struct {
	City    string
	Summary string
}

// Forecast reads a city's forecast.
func (c *Client) Forecast(ctx context.Context, city string) (Forecast, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/forecast?city="+url.QueryEscape(city), nil)
	if err != nil {
		return Forecast{}, err
	}
	response, err := c.http.Do(request)
	if err != nil {
		return Forecast{}, err
	}
	defer response.Body.Close()
	var forecast Forecast
	return forecast, json.NewDecoder(response.Body).Decode(&forecast)
}
