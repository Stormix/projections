---
section: authoring
---

- **Preview PostgreSQL changes before generating a Drizzle migration** (#1842). The [TypeScript extractor](packages/extractors/drizzle-typescript/README.md) reads a trusted schema module or committed PostgreSQL, MySQL and SQLite snapshots. You can try it from a source checkout while the bundled `drizzle-schema` reader remains available.
