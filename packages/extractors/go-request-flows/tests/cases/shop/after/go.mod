module example.com/shop

go 1.24

require (
	github.com/go-chi/chi/v5 v5.0.0
	github.com/lib/pq v1.0.0
	github.com/redis/go-redis/v9 v9.0.0
)

replace (
	github.com/go-chi/chi/v5 => ../../../fixtures/stubs/chi
	github.com/lib/pq => ../../../fixtures/stubs/pq
	github.com/redis/go-redis/v9 => ../../../fixtures/stubs/go-redis
)
