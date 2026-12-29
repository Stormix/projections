# Images

Pass `--png FILE` to `show` or `compare` to save a PNG of what the Inspector
renders, for READMEs, pull request comments, or anywhere that shows images but
can't run a renderer. Text (or JSON) output still prints as usual:

```sh
projections show -p files --png files.png                          # the working tree
projections show v1.2.0 -p files --color-mode dark --png files.png # one revision
projections compare main...feature -p files --png change.png       # the renderer's default mode: its diff, when it has one
projections compare main..HEAD -p files --progress 0.5 --png mid.png
projections compare main..HEAD -p files --mode side-by-side --png pair.png
projections compare main..HEAD -p files --mode animated --png head.png # animated, at the head (progress 1)
projections show --from saved.comparison.json --png saved.png
projections show --from saved.comparison.json --side after --png head.png
projections show -p files --frame none --png bare.png             # the renderer's content alone
```

By default, the PNG renders as a single rounded card with a hairline border: the
renderer's content at the top, followed by its legend and summary bar separated
by hairlines. The area outside the rounded corners is transparent with a pixel
of breathing room around the card, so it blends cleanly onto any background,
including GitHub's light and dark READMEs. Card surfaces, borders, and rules
follow `--color-mode`; for a README, draw both with `--color-mode light,dark`
and switch between them using `<picture>` and `prefers-color-scheme`.
`--theme light|dark` is `--color-mode`'s former name, deprecated: it still
works, with a warning, until a later minor release
([#1935](https://github.com/githubnext/projections/issues/1935)). `--theme`
itself names a theme, which colors the [`--html` page](html-pages.md#theme).

<!-- prettier-ignore -->
| Option | Default | Meaning |
|---|---|---|
| `--png FILE` | | Path of the PNG to create. Never overwrites an existing file. All other image options require this, `--apng` or `--frames`. |
| `--apng FILE` | | Comparisons only (instead of `--png`): captures the animated playback as the viewer loops it back and forth at 1× speed and writes it to the new animated PNG `FILE`, which loops forever (see animations below). |
| `--frames DIR` | | Comparisons only (instead of `--png`, and together with `--apng` if you like): captures the same playback as PNG frames in the new directory `DIR`, for other formats or your own encoder (see animations below). |
| `--fps N` | `12` | Used with `--apng` and `--frames`: sampling rate from 1–60 frames per second. |
| `--color-mode light\|dark` | `light` | The color mode the renderer draws in. `light,dark` draws both, each at `FILE`'s name with the color mode before its extension (`files.light.png`, `files.dark.png`): laid out and sized once, the second is the first redrawn in its color mode, the same size, rather than drawn from scratch. |
| `--frame card\|none` | `card` | `card` wraps the renderer's content, legend, and summary bar in a rounded card with transparent corners. `none` outputs the renderer's content edge to edge and opaque for embedding in your own frame. Either way the image is sized as below. |
| `--matte COLOR` | | Card frame only: fills outside the rounded corners with `#rgb` or `#rrggbb` instead of transparency, for image formats without alpha (see animations below). |
| `--width N`, `--height N`, `--max-width N`, `--max-height N` | the content's | The image's exact width and height, or the most they are, in CSS pixels (64–4096), including the card's border; one per axis. Content smaller than an exact size sits where its renderer puts it (graphs centred, tables at the top); larger content is scaled down to fit (see sizing below). |
| `--scale N` | `1` | Device pixels per CSS pixel (0.5–4); use `2` for high-density displays. |
| `--mode animated\|side-by-side\|diff` | the renderer's default | Comparisons only. Without `--mode`, it defaults to the mode the Inspector opens in: the renderer's diff if it supports one, otherwise side by side. Choosing an unsupported mode fails and lists the available modes. |
| `--progress 0..1` | `1` | Animated comparisons only (implies `--mode animated`): transition progress, from 0 (base) to 1 (head). |
| `--side before\|after` | | Comparisons only: renders a single side as an extraction using the renderer from the comparison's definition (so a pull request's head is drawn by the base's renderer). |
| `--browser PATH` | | Path to the browser executable (see below). |
| `--timeout SECONDS` | `60`, plus a second for every five entities (at most 600) | Maximum time the renderer has to finish painting. |

**Sizing.** Like CSS, `--width` and `--height` set the size and `--max-width`
and `--max-height` cap it; unlike a web page, an image you don't size hugs its
content (up to 4000 × 4096 CSS and 8192 device pixels), and content too big for
its box is scaled down, with a warning below 60%, rather than overflowing. Sizes
are the card's border box; `--scale` is the device pixel ratio. Content filling
any width (tables) gets 1280. The summary bar widens it up to 1280, then wraps.
`--apng` and `--frames` are one size for every frame; `--entity` keeps 1280×800.

On `show`, `--from FILE` renders a saved extraction or comparison without
running any extractor; `--definition`, `--trust`, and the container options
behave as usual. `projections check --png FILE` renders a projection the same
way, 1280 pixels wide and at most 800 tall.

**Animations.** `--apng FILE` captures an animated comparison exactly as the
viewer loops it at 1× speed (forward from base to head, a hold, backward, and a
hold, with direction-specific motion, pacing, and per-step holds) as one looping
animated PNG: each hold is one frame with its full duration, starting at the
base hold, and both endpoints omit change highlighting. It keeps full color and
alpha, so it sits cleanly on any background, and plays in browsers and on
GitHub. Repeated frames join, and later ones hold only what changed. The page
opens once and steps through it; `light,dark` records each color mode on that
page.

```sh
projections compare main..HEAD -p files --color-mode dark --scale 2 --apng change-dark.png
```

`--frames DIR` writes the same playback (with `--apng`, from one capture) as
`000.png`, `001.png`, … and `frames.json` (each frame's `file`, `progress`,
`direction`, and `durationMs`). ffmpeg is optional, for other formats. GIF's
binary transparency fringes rounded corners, so give it a `--matte` matching the
page and color mode (`#0d1117` for GitHub's dark mode) and a palette:

```sh
projections compare main..HEAD -p files --color-mode dark --matte '#0d1117' --frames frames
node -e 'const {frames} = require("./frames/frames.json") // the last file again keeps its duration
for (const f of frames) console.log(`file frames/${f.file}\nduration ${f.durationMs / 1000}`)
console.log(`file frames/${frames.at(-1).file}`)' > list.txt
ffmpeg -f concat -i list.txt -vf 'split[a][b];[a]palettegen=reserve_transparent=0[p];[b][p]paletteuse=dither=none' -loop 0 change-dark.gif
```

`--scale` applies inside the renderer's frame as well, so `--scale 2` produces
crisp text for high-density displays.

**Browser.** The CLI does not bundle a browser. Instead, it drives an installed
Chrome, Chromium, or Microsoft Edge headlessly over the Chrome DevTools Protocol
using a lightweight built-in client. It looks for a browser in this order:
`--browser PATH`, the `PROJECTIONS_BROWSER` environment variable, the first
match on `PATH` among `google-chrome`, `google-chrome-stable`, `chromium`,
`chromium-browser`, `microsoft-edge`, `msedge` (plus `chrome.exe` and
`msedge.exe` on Windows), and finally standard install paths
(`/Applications/*.app` on macOS, Program Files and local AppData on Windows,
`/opt/google/chrome` on Linux). If none is found, the command fails and mentions
`--browser`. GitHub-hosted runners include Chrome out of the box.

**Running as root.** The browser keeps its sandbox unless you turn it off, and
Chrome refuses to launch as root (such as inside a container) with its sandbox
on. Run the command as a regular user where you can. Where you can't, opt in
with `--browser-no-sandbox` (on `check` and on `--png`) or by setting
`PROJECTIONS_BROWSER_NO_SANDBOX=1`, which every command that starts a browser
reads, including `serve` and the MCP server. The CLI never turns the sandbox off
on its own, and prints a warning when it does. The trade-off: with the sandbox
off, a custom renderer from the repository still runs in its sandboxed frame,
but without the browser's process isolation, so a renderer that exploits a
browser bug reaches the machine with the rights of the user running projections
(root, here). Turn it off only where the container or virtual machine is itself
the isolation, and pair it with `--trust` only for code you have reviewed.
`projections doctor` warns if run as root, or when the variable is set.

The browser launches with a clean temporary profile, no extensions, sync,
first-run UI, or background networking, and blocks DNS resolution for every host
except `127.0.0.1`. On Unix it communicates over `--remote-debugging-pipe` (file
descriptors 3 and 4) without opening a port; on Windows, where extra descriptors
cannot be passed, it binds an ephemeral loopback port recorded only in the
private profile. The browser runs in its own process group (Unix) or Job Object
(Windows) and is shut down cleanly—along with its child processes and temporary
profile—on success, failure, or Ctrl+C.

Across all processes for a user, at most two browsers launch at the same time:
each launch holds one of two lock files in `browser-launches/` inside the cache
directory until its DevTools connection responds. This staggers parallel test
runs or concurrent sessions so macOS doesn't abort simultaneous launches. If a
browser is killed by a signal before responding, the CLI retries launching it
once. A single `check` run reuses one browser across every projection's renderer
checks and image, and the Inspector service keeps its thumbnail/screenshot
browser alive for 30 seconds after each render; every render still uses an
isolated browser context so no state leaks between them.

**What is rendered.** The CLI computes the document identically to `show` or
`compare`, then opens the Inspector's mountable bundle at the reserved origin
`https://projections.invalid` with no listening server. Using the DevTools Fetch
domain, the CLI intercepts every request from the page, its Workers, and its
renderer frames and answers them in-process (serving the page, Inspector assets,
and the Inspector service in document mode for `/api/`, `/renderers/`, and
`/custom-renderers/`). The chrome-free snapshot page validates the document with
the shared Engine and renders it through the host stage—legend included—under
the Inspector's normal policies: built-in renderers come from the executable and
run inside `sandbox="allow-scripts"` frames with a strict content security
policy (no network). Custom renderers are served from their definition revision
under the same [trust rule](../contracts.md#trust) as the Inspector: a custom
renderer is repository code and requires `--trust` (also accepted with `--from`
and `--before-extraction`, where it authorizes only the renderer); without
`--trust`, the CLI falls back to the built-in renderer for that schema and notes
it on stderr. Custom comparator comparisons are displayed as computed once both
extractions pass verification.

**Same input, same image.** The snapshot page signals readiness only after every
pane has acknowledged painting the requested progress (via the renderer's
`rendered` message), fonts have loaded, and two additional frames have elapsed
with playback paused. Rendering runs in software with a fixed viewport and
scale, sRGB color, no font hinting or subpixel text, hidden scrollbars, reduced
motion, the `en-US` locale, and UTC. The CLI then captures screenshots until two
consecutive frames are identical (printing a note if a renderer never settles).
Two renders of the same document with the same browser and fonts match in
dimensions and pixels, aside from minor one-level anti-aliasing variations
Chrome's software rasterizer occasionally produces on rounded corners across
launches; different machines, browser versions, or system fonts can vary more.

**Not SVG.** Image output is raster-only. Because renderers are untrusted code
running inside sandboxed frames, an SVG they emit could contain scripts,
external references, or markup that escapes its frame. Safe vector export would
need a sanitizer and a dedicated vector renderer contract, which is future work.
