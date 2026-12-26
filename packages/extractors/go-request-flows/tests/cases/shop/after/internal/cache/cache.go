// Package cache keeps sessions and listings in Redis.
package cache

import (
	"context"
	"time"

	"github.com/redis/go-redis/v9"
)

// Cache is a Redis cache.
type Cache struct{ client *redis.Client }

// New connects to Redis at address.
func New(address string) *Cache {
	return &Cache{client: redis.NewClient(&redis.Options{Addr: address})}
}

// Lookup reads a cached value.
func (c *Cache) Lookup(ctx context.Context, key string) (string, bool) {
	value, err := c.client.Get(ctx, key).Result()
	return value, err == nil
}

// Store caches a value for a minute.
func (c *Cache) Store(ctx context.Context, key, value string) error {
	return c.client.Set(ctx, key, value, time.Minute).Err()
}
