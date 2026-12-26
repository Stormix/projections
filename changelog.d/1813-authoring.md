---
section: authoring
---

- **Add your team's conventions to `python-public-api` in Python** (#1813). It's built from its public Python library, `githubnext-projections-python` (`projections_python.api`): `defaults(options)` are named stages that find a project's packages, read their modules and parse them with Python's `ast`, as the built-in does. An extension is a small Python program that runs `run` with those stages and its own, keeping every declaration the built-in draws under the same ID (see [Extending](packages/extractors/python-public-api/README.md#extending)). Until it publishes to PyPI, install it and the Python SDK from this repository at your release's tag ([the library's README](packages/extractors/sdk-python/python/README.md)).
