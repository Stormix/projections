// Package fiber registers routes with fiber.
package fiber

import "github.com/gofiber/fiber/v2"

// App is the server's app.
func App() *fiber.App {
	app := fiber.New()
	app.Use(logger)
	// Middleware for a prefix, or for each of several, runs only below it.
	app.Use("/api", audit)
	app.Use([]string{"/api/users", "/meta"}, trace)
	// Middleware held in a field, for two prefixes: each gets it.
	app.Use([]string{"/api/teams", "/meta"}, settings.Guard)
	app.Get("/", root)
	api := app.Group("/api", authenticate)
	api.Get("/users", users)
	api.Get("/projects", projects).Post("/projects", createProject)
	api.Route("/teams", func(r fiber.Router) {
		r.Get("/", teams)
		r.Post("/", createTeam)
	})
	meta := fiber.New()
	meta.Get("/info", info)
	app.Mount("/meta", meta)
	// An app used at several prefixes is mounted at each.
	shared := fiber.New()
	shared.Get("/status", status)
	app.Use([]string{"/one", "/two"}, shared)
	return app
}

func logger(*fiber.Ctx) error        { return nil }
func authenticate(*fiber.Ctx) error  { return nil }
func root(*fiber.Ctx) error          { return nil }
func users(*fiber.Ctx) error         { return nil }
func teams(*fiber.Ctx) error         { return nil }
func createTeam(*fiber.Ctx) error    { return nil }
func info(*fiber.Ctx) error          { return nil }
func projects(*fiber.Ctx) error      { return nil }
func createProject(*fiber.Ctx) error { return nil }
func audit(*fiber.Ctx) error         { return nil }
func trace(*fiber.Ctx) error         { return nil }
func status(*fiber.Ctx) error        { return nil }

// config is the middleware the app is configured with.
type config struct{ Guard fiber.Handler }

var settings = config{Guard: guard}

func guard(*fiber.Ctx) error { return nil }
