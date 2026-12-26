package main

import "example.com/held/internal/wiring"

func main() {
	if err := wiring.Serve(); err != nil {
		panic(err)
	}
}
