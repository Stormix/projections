---
section: behaviour-changes
---

- **Breaking change to the `projections-extractor-prisma` Rust crate's API** (#1803). `Index` gains five public fields for Prisma 8 contracts (`prefix`, `method`, `predicate`, `expression` and `options`), `Enum` gains `stored_values` for non-string contract members, and `IndexField::sort` can now hold a nulls placement (`desc nulls last`, `nulls first`). `Index` and `Database` are now `#[non_exhaustive]`, so code outside the crate can no longer build either with a struct literal or match all of its fields: build an `Index` with `Index::new(kind, span)` and set the fields it needs, and start a `Database` with `Database::new`. Fields added later won't break such code again. The `prisma-schema` built-in's output for Prisma 5–7 schemas is unchanged.
