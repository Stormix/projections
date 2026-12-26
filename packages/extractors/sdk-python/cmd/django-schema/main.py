"""The `django-schema` built-in: `projections_django.schema`'s default composition, run as an extractor. A team's own
extractor composes its conventions on top of the same `defaults`."""

from projections_django.schema import defaults, main

main(defaults)
