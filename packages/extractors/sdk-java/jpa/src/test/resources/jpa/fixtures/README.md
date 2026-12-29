---
description: "The Rust jpa-schema's outputs the Java jpa library is held to, byte for byte, and how to produce them again"
---

# Golden fixtures

`GoldenTest` runs the Java library on every case in `cases.json` and compares
what it writes, as the canonical JSON the Engine hashes (RFC 8785), with the
golden of the same name in `goldens/`. Each golden is what the Rust
`jpa-schema` built-in, before it moved to this library, wrote to stdout for that case: its extraction, or its
failure report. Two differences are accepted, and `GoldenTest` applies each
explicitly to the golden, after checking the golden says what it replaces:

- Item order, in every case: the Rust built-in wrote items in the order it mapped
  them, and the Java SDK's `finish` sorts them by ID. The Engine sorts them the
  same way as it reads either (`sort_items`), so the saved extraction is the
  same.
- `shop-outside`: an anchor outside the repository is an error no extractor
  authored. The Rust SDK summarizes it as "The extractor failed", and the Java
  SDK names the exception's type.

Two failures aren't goldens, since their first error's message is the SDK's
own JSON parser's or UTF-8 decoder's: a snapshot that isn't JSON
(`snapshots/broken.json`) and one that isn't UTF-8 (`snapshots/latin1.json`).
`GoldenTest` checks their summary, path and message's opening words instead.

One difference is the Java SDK's, and no case pins it: the Java SDK refuses an
anchor with a `..` segment, and the Rust SDK accepts one that stays in the
project. A selection such as `src/../src/main/java` selected nothing in Rust (no
file starts with it) and fails in Java; a snapshot such as
`exports/../schema.json` is read in Rust and refused in Java. The built-in
refuses such a selection as an invalid input before its program starts, and
reads a snapshot in Rust.

The inputs:

- `cases.json`: each case's name, the revision it examines (a directory in
  `revisions/`) and its definition's inputs.
- `revisions/`, the examined revisions:
  - `clinic` is the built-in's own fixture
    (`packages/extractors/jpa-schema/tests/fixtures/clinic`).
  - `names`, `ids`, `inheritance`, `joined`, `collections`, `embeddables`,
    `extras`, `owners`, `quoted`, `quoted-joins`, `templates` and `unresolved`
    are the scenarios of the Rust crate's pinned output test (`tests/output.rs`).
  - Each `mapping-*`, `parse-*` and `lex-*` revision holds the sources one of
    the Rust library's unit tests reads (`jpa/src/tests.rs`,
    `parse/tests.rs` and `lex/tests.rs`). A `parse-*` or `lex-*` source ends
    with a `// jakarta.persistence` line, so a source that doesn't parse fails
    the extraction and its message and line are compared.
  - The rest are written for the inputs, the selection and the snapshot:
    `shop`, `snapshots`, `plain`, `invalid`, `broken-mapping`, `odd`, `empty`,
    `entityless`, `latin1`, `room`, `malformed-utf8` (ill-formed UTF-8 inside names, which
    Rust's `from_utf8_lossy` replaces subpart by subpart) and `long-literal`.

## Producing the goldens again

The goldens came from the Rust crates at commit
`ae8a95f59480fbec257f8bb35ab875032dfebe97`, before the built-in moved to this
library and they were removed. To produce them again, check out that commit and
save this scratch example as
`packages/extractors/jpa/examples/zz_java_goldens.rs`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_jpa::main(projections_extractor_jpa::defaults)
}
```

Build it with
`cargo build -p projections-extractor-jpa --example zz_java_goldens`, then run
this script with the example's binary and this directory, from the repository's
root:
`python3 gen.py target/debug/examples/zz_java_goldens packages/extractors/sdk-java/jpa/src/test/resources/jpa/fixtures`.
It writes every case's golden into `goldens/`. Delete the example and the
script after.

```python
import json, os, subprocess, sys

binary, fixtures = sys.argv[1], os.path.abspath(sys.argv[2])
for case in json.load(open(os.path.join(fixtures, 'cases.json'))):
    root = os.path.join(fixtures, 'revisions', case['revision'])
    request = {
        'protocolVersion': 0,
        'projection': {'id': 'schema', 'definition': {'id': 'schema', 'extractor': 'jpa-schema', 'inputs': case['inputs']}},
        'repository': {
            'mode': 'materialized', 'root': root, 'checkout': root,
            'revision': {'kind': 'working-tree', 'ref': 'working-tree',
                         'commit': '0000000000000000000000000000000000000000', 'dirty': False},
        },
        'capabilities': {'trusted': False, 'network': False},
    }
    run = subprocess.run([binary], input=json.dumps(request).encode(), capture_output=True)
    open(os.path.join(fixtures, 'goldens', case['name'] + '.json'), 'wb').write(run.stdout)
```

The example is the built-in's whole program: `jpa-schema` runs
`extract(cx, defaults)`, and `main` reads the request on stdin and writes the
extraction, or the failure report, on stdout. `Fixtures.request` builds the
same request for the Java library.
