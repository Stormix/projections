# Security architecture

Because Projections visualizes code changes, it regularly deals with code you
haven't reviewed yet—namely, a pull request's head. Its security model comes
down to a single rule: **Projections' own code and declarative data run freely;
repository code, on any revision, runs only when you explicitly trust it.** Six
layers enforce that boundary, from where an extractor executes all the way to
the page that displays the result.

## Threat model

We assume an adversary controls a pull request's head, including its source
code, projection definitions, extractor programs, and renderer bundles. They may
try to:

- Run their own code on your machine or in your CI with access to your
  credentials.
- Manipulate how their changes are explained so a reviewer overlooks something
  important.
- Exfiltrate private repository data through a custom renderer.
- Trick a hosted view into displaying projections CI never produced, or running
  their code inside the view.

We trust GitHub, the Actions runner, your browser, and the toolchains you
install yourself. Code you explicitly trust runs with whatever permissions you
give it—trust is the security boundary, not a sandbox.

## Layer 1: Extractors run in your CI, with your toolchain

Extractors only ever run where you run Projections: locally through the CLI, or
in your repository's own workflow via the GitHub Action. They use the toolchain
your project already provides, never one Projections installs, and a hosted view
never runs them.

Projections doesn't download things onto your machine. You and your CI jobs
install your projects' toolchains and dependencies, as you would for a build;
Projections runs last, after them, and uses what's there. It downloads only what
you ask for by name, saying so as it does ([network use](../runner/network.md)):
its own CI artifacts (`--remote`,
[Layer 5](#layer-5-artifacts-are-verified-before-theyre-shown)), a pull request
you review (`projections pr`), and, with `--trust` and `--remote`, a commit's
own Node packages from your registry when its lockfiles differ from the working
tree's (scripts disabled). The browser it draws images with is one already
installed. A toolchain an extractor runs is repository code, not Projections: it
may still fetch what it's configured to, as it would in your own build, and
`--offline` runs it in its offline mode or refuses it.

Every extractor run is closely supervised. Projections materializes the exact
Git revision into a disposable directory rather than touching your checkout. It
launches the extractor directly from an argv array—never through a shell—with
only `PATH`, a fixed locale and time zone, and the environment variables
explicitly named in its definition. No `HOME`, tokens, or proxies are passed
through unless declared.

The extractor and every child process it spawns are terminated together if it
hits its timeout (at most an hour), and its output size is capped. When you want
stronger isolation, you can run extractors inside a pinned container image with
no network access, a read-only filesystem, and dropped capabilities.

When an extractor fails, what others read (the CI artifact, pull request
comments, job summaries and annotations) says what failed and where: the
extractor's own summary, and its first error's file, line and code. What a tool
or the application said, which can quote a connection string or a value read
from configuration, stays in the run's log, with URL credentials removed, and
every failure says where that is: the CI job's log, or, on your own machine, a
file only you can read in your per-user cache
([the failure's log](../contracts/extractor-failure-log.md)).

Learn more: [the extractor process](../contracts/extractors.md#process) and
[container isolation](../runner/environments.md#optional-container-isolation).

## Layer 2: Repository code runs only with explicit trust

Built-in extractors that only read files always run freely because their code
ships inside the Projections executable, not in your repository. By contrast, a
custom extractor—or a built-in extractor that invokes your project's toolchain—
executes repository code, so it only runs when you pass `--trust` (or
`trust: true` in the Action). That trust covers both revisions in a comparison.

A comparison evaluates both revisions using one definition, defaulting to the
base revision's, so a pull request author can't rewrite how their own diff is
explained. Custom renderers count as repository code too and always require the
same trust (Layer 4), and so does the command a renderer package's
`renderer.json` declares to build it (`build`): the CLI runs it in the working
tree, as it runs a custom extractor, from its argv and never through a shell,
with `PATH`, a fixed locale and the variables the definition grants. It installs
nothing; the command uses what you installed. For extra safety when reviewing
someone else's PR locally, `projections pr` offers no way to grant trust at all.

When you do trust a pull request's head in CI, trigger the workflow on the plain
`pull_request` event (never `pull_request_target`) with no secrets, read-only
permissions, and `persist-credentials: false`—the same restrictions GitHub
already applies to pull requests from forks.

Learn more: [trust](how-it-works.md#trust),
[the trust contract](../contracts.md#trust) and
[trust in the Action](../setup/ci.md#trust).

## Layer 3: Comparators are data, interpreted in a sandbox

A comparator relates two extractions. Rather than running arbitrary code, a
custom comparator is a **comparator file** (`comparator.yaml` or
`<name>.comparator.yaml`) made of YAML declarations and CEL expressions. The
rules interpreter validates it on load and evaluates it under a deterministic
cost budget. Because CEL has no filesystem access, network, clock, randomness,
or unbounded loops, a comparator file can only compute a comparison from the two
extractions it receives. It never needs trust, and because it is deterministic,
anyone can rerun it to verify a saved comparison. These same limits apply to
files carried in CI artifacts: they supply data, never an executable module.

As defence in depth against bugs in the interpreter or its underlying CEL
implementation, the interpreter itself (`rules.wasm`, a WebAssembly module with
zero imports) always runs inside a sandbox:

- **In the CLI and on servers** (`projections-rules`, one process per check or
  comparison), it runs in [wasmi](https://github.com/wasmi-labs/wasmi), a
  WebAssembly interpreter capped at 10¹² fuel units, 256 MiB of memory (more for
  a large input, 24 bytes per input byte up to 4 GiB), and zero imports. Servers
  should also enforce a process deadline.
- **In browsers** (the Inspector and self-hosted views), it runs inside a
  dedicated Web Worker using the browser's WebAssembly engine, created for a
  single check or comparison and terminated immediately afterward. It is bounded
  by a wall-clock deadline (30 s by default) and the same memory cap. With zero
  imports, the module can't touch the network, the DOM, or storage, and the
  Worker shares no memory with the page—it only receives the comparator file and
  the two extractions.

Comparator files are the only supported form of custom comparator; no host runs
repository-supplied comparator modules or JavaScript. The built-in default
comparator, `default-comparator.wasm`, runs in the exact same sandbox.

Learn more: [comparator files](../contracts/comparisons.md#comparator-files) and
[custom comparators](../design/declarative-comparators.md#determinism-termination-and-cost).

## Layer 4: Renderers run in sandboxed frames

Every renderer is a web page loaded inside an iframe with
`sandbox="allow-scripts"` and a content security policy that grants no origin
and sets `connect-src 'none'`. It receives a single extraction or comparison to
draw, and it can't read local files, call APIs, or fetch network resources.

Even so, the sandbox doesn't close every way out, so a renderer could leak the
extraction data it was handed. Browser tests
(`packages/cli/browser/sandbox-gaps.spec.ts`) check each surface's renderer
frame in Chromium and WebKit:

- **Navigating itself** to another site is refused: a frame's navigation is
  checked against its embedder's `frame-src`, which admits no remote origin. The
  viewer and the Inspector admit loopback origins, for a renderer's development
  server, so a renderer there can navigate to another local server. Navigating
  the page and opening windows are refused by the sandbox.
- **WebRTC** reaches the network in both browsers: no content security policy
  directive browsers ship governs it, and a STUN request leaves the frame.
- **Connection hints:** a `preconnect` link opens a connection in WebKit, not in
  Chromium. DNS prefetching isn't measured: a name lookup isn't observable from
  a browser test. Served renderer responses send `X-DNS-Prefetch-Control: off`
  for the browsers that honour it; the `--html` and pull request artifact pages'
  frames (`blob:` and `srcdoc` documents) get no response headers.

That makes choosing which renderer to run a trust decision. A custom renderer, a
bundle or a package's output, is treated as repository code and requires
`--trust` (a trusted workspace in VS Code, or `trust: true` in the Action), just
like a custom extractor. That holds for every revision, including a bundle
already merged on the default branch: a renderer added or modified in a pull
request and the one maintainers merged follow the same rule. Without trust,
viewers fall back to the built-in renderer for the extraction's schema with a
notice, and `check` reports that the renderer checks need `--trust`.

When the CLI draws images or runs renderer checks, it starts a headless browser
with the browser's own sandbox on, which also isolates the renderer's process
from the machine. That browser uses no proxy and reaches no host but
`127.0.0.1`, an address included, and sends no WebRTC UDP, so a renderer's
WebRTC reaches nothing beyond it. Chrome won't start as root with it, so a root
container can turn it off explicitly with `--browser-no-sandbox`,
`PROJECTIONS_BROWSER_NO_SANDBOX=1`, or the Action's `browser-no-sandbox` input.
The CLI never does so on its own and warns when it's off. With it off, the frame
sandbox and content security policy above still apply, but a renderer that
exploits a browser bug reaches the machine with the rights of the user running
the CLI. Turn it off only where the container or virtual machine is itself the
isolation boundary.

Learn more: [the renderer frame protocol](../contracts/renderer-frames.md).

## Layer 5: Artifacts are verified before they're shown

When the Action uploads projections, it includes a manifest naming the
repository, workflow run, and commits, along with a SHA-256 digest for every
document. Before displaying anything, a hosted view confirms with GitHub that
the artifact came from the latest successful run for that exact head commit in
the same repository, and that a pull request's projected merge commit has that
head as its second parent.

Next, the view checks every file's digest and recomputes every extraction's
digest. When it compares extractions, it uses either the default comparator or
the comparator file named in the definition. The **base branch's push run**
supplies the file in its verified artifact. For v0 and v1, the view reads the
file at that commit instead. Because the **base** revision's comparator judges
the pull request, an author can't alter how their own PR is judged. If the PR
edits the comparator file, the view notes that and shows the head's comparison
only on request. Any mismatch in the manifest or archive rejects the entire
artifact, while a single document that fails its own checks is withheld and only
its projection is marked as failing verification.

Since artifact version 3, the producer also packages each projection's custom
renderer output, stored by digest. A renderer is code, so the pull request
workflow draws one only from the **base branch's push run**, and only when that
run had `trust: true`: the grant maintainers made in the base branch's workflow,
which a pull request can't change. It checks each file against the base
manifest's digests and sizes, draws in the browser's sandbox (Layer 4), names
the renderer in the comment, and keeps the built-in renderer one click away.
Nothing from the pull request's own run draws, a fork's included; a pull request
that changes the renderer is drawn by the merged one, and the comment says the
change draws once it's merged.

Locally, the CLI applies the same digest, commit, and definition checks before
reusing CI extractions, and marks an extraction as official only when it is
authenticated as the repository's own CI output. Passing `--remote` downloads
only from a completed run of this repository's Projections workflow for a push
or a same-repository pull request—never from a fork PR, since a fork runs its
own workflow files and could upload arbitrary artifacts. Similarly, importing a
local artifact directory with `--artifact DIR` marks it official only if its
attestation verifies and points to such a run; otherwise it is labelled
imported.

Learn more: [CI artifacts](../contracts/saved-documents.md#ci-artifacts) and
[CI artifacts as a source](../runner/caches.md#ci-artifacts-as-a-source).

## Layer 6: Nothing from a pull request runs in a hosted view

A hosted view never runs extractors, collects extractions on demand or accepts
uploads, and comparator files from artifacts are data interpreted inside the
sandbox above. The only code it may draw is a repository's **merged** custom
renderer, by the same rule as the pull request workflow (Layer 5): its output
from the base branch's push run in the same repository, never a fork's, and only
when that run had `trust: true`. A hosted view that draws one:

- checks each renderer file's size and SHA-256 against the verified manifest;
- runs it in `<iframe sandbox="allow-scripts">`, never with `allow-same-origin`,
  under the renderer policy (Layer 4), from a page whose `frame-src` admits no
  remote origin. The renderer's document gets that policy as a response header,
  or from a sandboxed frame served with it: a `srcdoc` frame inherits its
  embedder's policy, so the view's own page never embeds the renderer's HTML
  directly;
- labels which renderer drew, and from which commit, and keeps the built-in
  renderer one click away.

Nothing from the pull request's own run draws. Without a trusted base renderer,
projections draw with the built-in renderer for their schema. Every read uses
the viewer's own read-only GitHub permissions and re-checks access on each
request, so a repository's projections are only visible to people who can
already read that repository.

Hosted views are separate services built on the published
[CI artifact contract](../contracts/saved-documents.md#ci-artifacts); none is
part of this repository.

## Your responsibilities

Each layer still leaves a few operational decisions to the people who author
projections and run workflows or hosts:

<!-- prettier-ignore -->
| Surface | Author and operator responsibility |
|---|---|
| Extractor toolchain | Projections uses whatever toolchain is on `PATH` and never installs or pins one. Pin and review it as you would for a build, declare only the environment variables an extractor needs, and use [container isolation](../runner/environments.md#optional-container-isolation) for code you haven't reviewed. |
| Trust for repository code | Grant `--trust` (or `trust: true` in the Action) only for code you've reviewed, or inside a workflow triggered by the plain `pull_request` event with no secrets, read-only permissions, and `persist-credentials: false`. |
| Comparators | Review edits to classification rules. Verify the base push artifact's file digest and use its rules, never the PR artifact's, for the default judgment. |
| Renderer sandbox | If you [embed Projections in your app](embedding.md#embedding-projections-in-your-own-app), serve renderer bundles with [the renderer response headers](host.md#serving-renderer-bundles) and never weaken the frame's sandbox or content security policy. Load custom renderers only when the repository is trusted, matching the CLI. |
| Artifact digests | Don't add or edit files inside a `projections` artifact after the Action uploads it—an unlisted file rejects the whole artifact, and a modified document fails verification. Any custom viewer you build should verify documents with the Engine's loader. |
| Hosted views | Grant a hosted view access only to repositories whose projections readers should be able to view. Artifacts expire according to your repository's retention settings. |
| Agent viewer link | The viewer listens only on loopback behind a URL token that is new every time a viewer starts ([agent viewer](../design/agent-viewer.md)). Treat that URL like a secret: anyone on the machine who has it can watch the repository's projections. Once shared, rotate it with `projections view stop --rotate`. |

## Component overview

```text
  pull request head ──▶ your CI runner (the Projections Action)
                          ├─ extractors: your toolchain; repo code only with trust  Layers 1, 2
                          └─ comparator files: interpreted in a wasmi sandbox       Layer 3
                                   │
                                   ▼
                        projections artifact: manifest, documents, SHA-256 each
                                   │
                                   ▼
                        a hosted view
                          ├─ verifies run, commits, digests and comparisons         Layer 5
                          ├─ runs nothing from the pull request                     Layer 6
                          └─ renderers in sandboxed frames: built-in, or merged     Layer 4
```
