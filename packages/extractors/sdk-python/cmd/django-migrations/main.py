"""The `django-migrations` built-in: `projections_django.migrations`' default composition, run as an extractor. A team's
own extractor composes its conventions on top of the same `defaults`."""

from projections_django.migrations import defaults, run

run(defaults)
