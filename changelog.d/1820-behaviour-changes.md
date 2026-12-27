---
section: behaviour-changes
---

- **The `projections-extractor-spring-beans` Rust crate is removed** (#1820). `spring-di` now runs the `projections-spring` Java library, so the Rust library its stages lived in is gone. A Rust custom extractor that depends on `projections-extractor-spring-beans` no longer builds against this release: move it to a small Java program on `projections-spring`, whose stages, stage names and output are the same ([Extending](packages/extractors/sdk-java/spring/README.md#extending) shows the conventions example the Rust crate documented, in Java).
