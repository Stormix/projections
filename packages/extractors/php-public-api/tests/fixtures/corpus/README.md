# php-public-api's differential corpus

The inputs the Rust `php-public-api` library's output was captured over before
the library moved to PHP, with what it wrote for each. The PHP library's
`CorpusTest` (`packages/extractors/sdk-php/php-api/tests/CorpusTest.php`)
replays every case and compares: the Rust library is gone, so this is how its
byte-identical output stays checked.

- `packages/edge`: a hand-written package of edge cases (Latin-1 bytes, a
  duplicate declaration, unbalanced and unclosed constructs, a file of
  functions).
- `packages/sdk`: every other file, by path, of the PHP extractor SDK's `src` at
  the commit below, a real PHP 8.3 package.
- `cuts.json`: 864 files cut off part way, 16 for each PHP file in the two
  packages, at offsets drawn with a fixed seed, in 11 packages of up to 80
  (`[source, byte offset]`, the file being `src/f<index>.php` of `cut<package>`).
  They reach every place the lexer and parser can stop, and cut UTF-8 sequences
  in half. The test makes each package from the list.
- `manifests.json`: 3,047 `composer.json` texts, distinct, truncated and mutated
  copies of the fixtures' manifests, nearly every one invalid.
- `goldens/<package>.json` and `.warnings`: the Rust library's extraction
  (`serde_json` pretty-printed) and the warnings it gave, one a line. The test
  compares the extraction as JSON, with object keys in any order, and the
  warnings byte for byte.
- `goldens/manifests.json`: for each manifest, after a leading byte order mark
  is dropped as the Composer reader drops it, `object`, `not object`, or the
  line and serde_json's error (`<line>|<message>`). The PHP library's strict
  JSON reader must say the same.

Only first-party sources are here. The comparison the move was gated on also
covered third-party PHP (PEAR packages and php-src's build scripts) with 0
differences; their licenses keep them out of this repository.

## How it was made

The goldens were written by the Rust library at commit
`17ccf80fe6fbf4d7f3af1d03b14a9d41ba6de2b1` (main before the move), with this test
added to `packages/extractors/php-public-api/tests` and run as
`CORPUS=<build> CORPUS_OUT=<out> MANIFESTS=manifests.json MANIFESTS_OUT=goldens/manifests.json cargo test -p projections-extractor-php-public-api --test zz_capture`,
each `<out>/<package>.out` then saved as `goldens/<package>.json`:

```rust
use projections_extractor_php_public_api::collect;
use projections_extractor_sdk::{repository_files, testing};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

#[test]
fn capture_packages() {
    let Ok(corpus) = std::env::var("CORPUS") else { return };
    let out = Path::new(&std::env::var("CORPUS_OUT").unwrap()).to_path_buf();
    fs::create_dir_all(&out).unwrap();
    for entry in fs::read_dir(&corpus).unwrap() {
        let root = entry.unwrap().path().canonicalize().unwrap();
        let name = root.file_name().unwrap().to_string_lossy().into_owned();
        let files = repository_files(&root).unwrap();
        let definition = json!({"id": "api", "extractor": "php-public-api", "inputs": {}});
        let cx = testing::context(&root, definition).with_files(files);
        let text = match testing::extract(&cx, collect) {
            Ok(extraction) => format!("{}\n", serde_json::to_string_pretty(&extraction).unwrap()),
            Err(error) => format!("{error:#}\n"),
        };
        fs::write(out.join(format!("{name}.out")), text).unwrap();
        fs::write(out.join(format!("{name}.warnings")), cx.warnings().iter().map(|w| format!("{w}\n")).collect::<String>()).unwrap();
    }
}

#[test]
fn capture_manifests() {
    let Ok(cases) = std::env::var("MANIFESTS") else { return };
    let cases: Vec<String> = serde_json::from_str(&fs::read_to_string(cases).unwrap()).unwrap();
    let results: Vec<String> = cases
        .iter()
        .map(|text| match serde_json::from_str::<Value>(projections_extractor_sdk::without_bom(text)) {
            Ok(value) if value.is_object() => "object".to_owned(),
            Ok(_) => "not object".to_owned(),
            Err(error) => format!("{}|{error}", error.line()),
        })
        .collect();
    fs::write(std::env::var("MANIFESTS_OUT").unwrap(), serde_json::to_string(&results).unwrap()).unwrap();
}
```

The packages, `cuts.json` and the whole cut packages the capture read were made
with this script (Python 3):

```python
"""Builds php-public-api's differential corpus (first-party inputs only) and materializes its cut packages."""
import json, os, random, shutil, sys

FILES = os.path.dirname(os.path.abspath(__file__))
BASE = sys.argv[1]  # a checkout of the commit below
STAGE = sys.argv[2]  # this directory
BUILD = sys.argv[3]  # where the cut packages are made whole for the capture
CUTS_PER_FILE = 16
PER_PACKAGE = 80
SEED = 1959

shutil.rmtree(STAGE, ignore_errors=True)
shutil.rmtree(BUILD, ignore_errors=True)
os.makedirs(os.path.join(STAGE, "packages"))

# packages/edge is hand-written, and was copied in as it is.
sdk_src = os.path.join(BASE, "packages", "extractors", "sdk-php", "src")
names = sorted(os.path.relpath(os.path.join(d, f), sdk_src) for d, _, fs in os.walk(sdk_src) for f in fs if f.endswith(".php"))
chosen = names[::2]
for name in chosen:
    dest = os.path.join(STAGE, "packages", "sdk", "src", name)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    shutil.copyfile(os.path.join(sdk_src, name), dest)
with open(os.path.join(STAGE, "packages", "sdk", "composer.json"), "w") as f:
    f.write('{"name": "corpus/sdk", "autoload": {"psr-4": {"GitHubNext\\\\Projections\\\\Extractor\\\\": "src/"}}}\n')

sources = []
for package in ("edge", "sdk"):
    root = os.path.join(STAGE, "packages", package)
    for d, _, fs in os.walk(root):
        for f in fs:
            if f.endswith(".php"):
                sources.append(os.path.relpath(os.path.join(d, f), os.path.join(STAGE, "packages")))
sources.sort()
rng = random.Random(SEED)
cuts = []
for source in sources:
    size = os.path.getsize(os.path.join(STAGE, "packages", source))
    for offset in sorted(rng.sample(range(size), min(CUTS_PER_FILE, size))):
        cuts.append([source, offset])
packages = [cuts[i:i + PER_PACKAGE] for i in range(0, len(cuts), PER_PACKAGE)]
with open(os.path.join(STAGE, "cuts.json"), "w") as f:
    f.write("[\n" + ",\n".join(json.dumps(p) for p in packages) + "\n]\n")

cases = json.load(open(sys.argv[4]))  # the manifest texts
with open(os.path.join(STAGE, "manifests.json"), "w") as f:
    f.write("[\n" + ",\n".join(json.dumps(c, ensure_ascii=False) for c in cases) + "\n]\n")

# What the Rust capture reads: every package, the cut ones made whole.
os.makedirs(BUILD)
for package in ("edge", "sdk"):
    shutil.copytree(os.path.join(STAGE, "packages", package), os.path.join(BUILD, package))
for n, files in enumerate(packages):
    root = os.path.join(BUILD, f"cut{n}")
    os.makedirs(os.path.join(root, "src"))
    with open(os.path.join(root, "composer.json"), "w") as f:
        f.write('{"name": "corpus/cut%d", "autoload": {"classmap": ["src/"]}}\n' % n)
    for i, (source, offset) in enumerate(files):
        data = open(os.path.join(STAGE, "packages", source), "rb").read()[:offset]
        open(os.path.join(root, "src", f"f{i}.php"), "wb").write(data)
print(len(sources), "sources,", len(cuts), "cuts in", len(packages), "packages,", len(cases), "manifests")
```
