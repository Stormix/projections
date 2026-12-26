module example.com/hosts

go 1.24

require github.com/go-resty/resty/v2 v2.0.0

replace github.com/go-resty/resty/v2 => ../../../fixtures/stubs/resty
