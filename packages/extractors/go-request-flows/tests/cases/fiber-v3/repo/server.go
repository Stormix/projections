// Package fiberv3 registers routes with fiber v3, which runs a route's handlers in order: the last one handles.
package fiberv3

import "github.com/gofiber/fiber/v3"

// App is the server's app.
func App() *fiber.App {
	app := fiber.New()
	app.Get("/orders", auth, listOrders)
	app.Post("/orders", createOrder)
	return app
}

func auth(fiber.Ctx) error        { return nil }
func listOrders(fiber.Ctx) error  { return nil }
func createOrder(fiber.Ctx) error { return nil }
