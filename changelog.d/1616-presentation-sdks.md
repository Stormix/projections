---
section: authoring
---

- **Every extractor SDK writes an extraction's `presentation` declarations** (#1616). An extraction can list the top-level `data` fields it owns that hold values in its ecosystem's own idiom for presentation, beside the structured fields a comparison judges, as `presentation: [{field, kinds?, collection?}]`, and a difference in such a field is never a change when both sides of a comparison declare it (see [presentation data](docs/design/presentation-data.md)). Each SDK has a `Presentation` type and takes the field like `volatile`: TypeScript's `extraction()` and `result()` take `presentation`, Python's take `presentation=`, Go's `Extraction` has `Presentation []Presentation`, and the Rust and .NET SDKs' `Extraction` has `presentation` and `Presentation`. An extraction that sets none leaves the field out.
  - **Rust: `schema::Extraction` has a new public field, `presentation`** (#1616). A struct literal that lists every field of `schema::Extraction` no longer compiles until it adds `presentation: None`. The JSON it reads and writes is unaffected.
