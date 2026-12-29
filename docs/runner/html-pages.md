# HTML pages

Pass `--html FILE` to `show` or `compare` to write one self-contained HTML file
that presents the projection the way the Inspector does without its
surroundings, drawn by its real renderer: hover items, select one to see its
details in a card beside it, switch the scope between changes and everything,
and, for a comparison, switch between the renderer's modes (animated, side by
side, its diff) and scrub or play the transition where the renderer supports it.
The file opens from disk (`file://`) in a browser with no server and no network,
so you can attach it to an issue, archive it with a build, or send it to someone
without Projections. Normal text (or JSON) output is still printed as usual, and
`--html` combines with `--png` in one run:

```sh
projections show -p files --html files.html
projections compare main...feature -p files --html change.html --png change.png
projections show --from saved.comparison.json --html saved.html
```

`--html` never overwrites an existing file. When it is written, the command
prints `Wrote FILE (SIZE)` to standard error in every output mode, as `--png`
prints `Wrote FILE`. The image options (`--color-mode`, `--mode`, `--progress`,
`--side`, sizes and frames) apply only to images: the page follows the reader's
light or dark preference and opens in the renderer's default mode, and the
reader chooses the rest.

**What the file holds.** Building the page runs no browser. The CLI computes the
document exactly as `show` or `compare` does and writes it into the page along
with the Inspector's page script and stylesheet, the shared Engine (its Worker
and Wasm modules), and the renderer documents: the built-in renderer the
definition names and the one its schema falls back to, and the document's custom
renderer under the same [trust rule](../contracts.md#trust) as `--png`. A
renderer can show other built-in renderers in frames of its own, as the gallery
does, so with the gallery or a custom renderer the page holds every built-in
one. A custom renderer, being repository code, needs `--trust` (also accepted
with `--from` and `--before-extraction`, where it authorizes only the renderer);
without it, the page draws with the built-in renderer for the schema and the CLI
notes it on stderr. With `--from`, the custom renderer is found as it is for
`--png`, including `--projections DIR`. Custom comparator comparisons are
presented as computed; the page runs no comparator.

The Engine, the renderers and the page script make up most of the file. All but
the page script and stylesheet are gzipped, and the page inflates them in the
browser, so a comparison a built-in renderer draws is about 4 MB, one a custom
renderer draws about 8 MB, and a large document adds a fraction of its JSON.
Past 32 MB the CLI still writes the file, with a warning that a browser may be
slow to open it.

The file also carries the licenses of everything it bundles: a comment at its
top says what it bundles and holds Projections' MIT license, and the
`#projections-notices` element holds every license and third-party notice (those
`projections licenses` prints for the page's parts, and a custom renderer's own
`THIRD_PARTY_NOTICES.txt`), gzipped in base64.

**Isolation.** The page carries a content security policy that admits only its
own scripts and allows no connections: nothing is fetched, from the network or
from disk. Each renderer runs in a `sandbox="allow-scripts"` frame with an
opaque origin, under the same renderer policy as in the Inspector (no network),
loaded from a Blob document made from the copy in the file. The document is
data; the renderers are code, exactly as `--png` and the Inspector would run
them.

**Captured by a headless browser.** The page starts its Engine in a Worker after
it has parsed, so its `load` event waits until the view has drawn (or couldn't
start), at most 30 seconds. A tool that captures a page once it has loaded, such
as `chrome --headless --screenshot`, `--print-to-pdf` or `--dump-dom`, captures
the projection rather than its "Starting the shared engine…" screen. A framed
page doesn't wait: its framing page says `hello` when it loads.

**Framed by another page.** A page that shows the file in a sandboxed,
cross-origin frame (`sandbox="allow-scripts"`) can put its comments on the
projection's items, follow the selection and theme it with the
[embedding bridge](../contracts/embedding-bridge.md), a small `postMessage`
protocol the page speaks only once the framing page says `hello`.

## Theme

To match the site you publish the page on, give `--theme` a theme, as
`projections view --theme` takes one: a
[built-in theme](agent-tools.md#built-in-themes)'s name (`projector`, the
default; `github`; `claude`; `chatgpt`; `t3code`), or a
[theme seed](agent-tools.md#a-theme-seed-for-another-apps-browser-pane), inline
JSON or a JSON file (write `./github` for a file named `github`). The CLI checks
it and writes it into the page, which derives its whole theme from it in the
color modes it covers: both for a built-in theme, the modes it names for a seed.
The reader's light or dark preference still chooses the mode, and a mode the
seed leaves out keeps the default theme.

```sh
projections compare main...feature -p files --html change.html --theme site-theme.json
```

A seed's `sans` and `mono` are font family names: they apply where the reader
has those fonts, since the page loads none. One file can take different colors
wherever it is linked from: a theme in the page's URL, `?theme=` holding a
built-in theme's name or a seed's percent-encoded JSON as in the viewer's link,
overrides the written one mode by mode, and an invalid one is ignored. A page
that frames the file can also theme it with the
[embedding bridge](../contracts/embedding-bridge.md#theme). From highest to
lowest, the page takes:

1. a framing page's `theme` message: its color mode, and its colors in that
   mode, over the theme's colors (a seed's font families stay, since the message
   carries none);
2. the theme in the page's URL;
3. the theme written with `--theme`;
4. the default theme, `projector`.

A theme colors only the `--html` page: images draw in Projections' own theme in
the color modes `--color-mode` names, so draw them in another run. The
[pull request artifact page](../setup/pull-request-artifacts.md)
(`--pr-artifact`) is drawn in `github`, so it takes no `--theme`.
