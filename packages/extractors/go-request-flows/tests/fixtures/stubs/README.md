Synthetic stand-ins for the router and client libraries the fixtures import, each declaring only the API the fixtures
call. The modules of the end-to-end cases (`tests/cases/*/`) and of `tests/fixtures/shared` `replace` the real modules
with these directories, so the Go helper loads them offline with an empty module cache. Route discovery and sink
classification go by import path and type name, as they do for the real modules.
