---
section: behaviour-changes
---

- **`jpa-schema` needs Java 17 or newer on `PATH`** (#1961). It reads Java and Kotlin sources with its own Java program, so a machine that extracts it needs Java 17 or newer (a JDK or a JRE) on `PATH`, outside the repository; before this release it needed nothing. Projections never installs it: without it the extraction fails saying so, and `projections doctor` says so first. It still needs no `--trust`, and reading a snapshot (`inputs.snapshot`) or a revision without Java or Kotlin sources needs no Java ([decision 0092](.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).
- **`jpa-schema` refuses an `inputs.sources` selection with a `..` segment** (#1961), or an absolute one, as an invalid input: "inputs.sources isn't a list of sources". Before, such a folder or glob selected nothing, such a file was read under a path with `..` in it, and one outside the project failed as "The extractor failed". Name each selection relative to the project, without `..`.
- **The `projections-extractor-jpa` Rust crate is removed** (#1961). A Rust custom extractor that depends on it no longer builds against this release: move it to a small Java program on the `jpa` library, whose stages, stage names and output are the same ([Extending](packages/extractors/sdk-java/jpa/README.md#extending) shows the naming example the Rust crate documented, in Java).
