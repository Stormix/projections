"""The `python-public-api` built-in: `projections_python.api`'s default composition, run as an extractor. A team's own
extractor composes its conventions on top of the same `defaults`."""

from projections_python.api import defaults, run

run(defaults)
