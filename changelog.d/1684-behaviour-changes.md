---
section: behaviour-changes
---

- **The `go-orm` library proves a call is made on the ORM before it counts** (#1684). `read(path, source)` now returns a file's candidate calls in `File::calls`, and `prove(files, modules)` fills `registrations`, `unnamed_registries` and `mappers` with those made on xorm or GORM; the `files` stage runs it. A custom extractor that calls `read` itself calls `prove` after reading its files. `registers_models(source)` is replaced by `registering_sources(files)`, which reads a project's Go sources and `go.mod` files together. A model registered through a value whose ORM type isn't declared in the source read is no longer found.
