---
section: authoring
---

- **Add your team's conventions to `django-schema` in Python** (#1805). It's built from its public Python library, `githubnext-projections-django` (`projections_django.schema`): `read` loads the project's model registry with its own Python, as the built-in does, and `defaults(options)` are named stages that draw it. An extension is a small Python program that runs `main` with those stages and its own, keeping every table, column and key the built-in draws under the same IDs (see [Extending](packages/extractors/django-schema/README.md#extending)). Until it publishes to PyPI, install it and the Python SDK from this repository at your release's tag ([the library's README](packages/extractors/sdk-python/django/README.md)).
- **The Python extractor SDK checks alternative subject anchors with `request.subject_matches_any(patterns)`** (#1805), as the Rust SDK's `Context::subject_matches_any` does. For example, `["**/*.csproj", "**/*.fsproj"]`. The alternatives that match are the anchors; when none does, every one is missing. An alternative without a wildcard outside the declared scope is left out, which is an error only when every alternative is.
