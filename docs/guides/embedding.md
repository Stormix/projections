# Embedding Projections

## Viewing saved documents outside the CLI

Saved extractions and comparisons are plain JSON: the Action's `projections`
artifact holds one extraction for each projection
([its contract](../contracts/saved-documents.md#ci-artifacts)), and
`projections show --output` and `projections compare --output` write them too.
These are the supported ways to present them today:

- **A self-contained page.** `--html <FILE>` on `projections compare` and
  `projections show` writes one HTML file that presents the document with its
  real renderer, interactively, with no server or network. Publish it anywhere
  that serves static files. It holds the viewer, the engine and the renderers as
  well as the document, so it weighs megabytes however small the document is. To
  match your site, `--theme THEME` writes a
  [theme](../runner/html-pages.md#theme) into it, a built-in theme's name or a
  theme seed, and a theme in its URL's `?theme=` overrides that one, so one file
  takes the colors of each site that links to it.
- **Two saved extractions, compared.**
  `projections compare --before-extraction before.json --after-extraction after.json`
  compares them without a repository or running any extractor; add
  `--output comparison.json` to save the comparison and `--html`, `--png`,
  `--apng` or `--frames` to present it. The
  [saved comparison example](../../examples/saved-comparison/README.md) runs it
  on two saved extractions.
- **A saved comparison, again.** `projections show --from comparison.json`
  presents a saved extraction or comparison as text, or with `--html`, `--png`,
  `--apng` or `--frames`, without running anything.
- **On your machine.** `projections view --document comparison.json --open`
  opens the viewer on a saved document. It serves loopback only, for the person
  at that machine, so it isn't a way to host a viewer for others. In VS Code,
  **Projections: Open Artifact…** opens one too.
- **In pull requests.** The [GitHub Action](../setup/ci.md) reports each run in
  the job summary, with PNG `snapshots` if you ask for them, and
  [the pull request workflow](../setup/pull-request-comments.md) keeps a comment
  showing what a pull request changes. The Action's `hosted-url` input links its
  summary to your own hosted view at `<hosted-url>/<owner>/<repo>/pull/<number>`
  (or `/commit/<sha>`); Projections links to such a service but doesn't provide
  one.

There isn't yet a supported, lightweight viewer to host once and point at many
saved documents: the host packages below aren't published, and the page `--html`
writes is not a template. How it holds the document is internal and may change
between releases, so write each page with the CLI rather than editing one.

## Embedding Projections in your own app

> [!IMPORTANT]
> **Not published yet.** The host packages this section describes
> (`@githubnext/projections-host` and `@githubnext/projections-host-vscode`) are
> private workspaces of this repository, not npm packages: `npm install` can't
> find them, and they depend on other unpublished workspaces (see
> [packages](../contracts/packages.md)). To use them today, build your app
> inside a checkout of this repository: with the toolchains
> [Development](../../CONTRIBUTING.md#development) lists, run `npm ci`, then
> `npm run tools -- build @githubnext/projections-host`, as the Storybook
> stories and the Inspector do. Their API may change between releases without
> notice. Until they are published, the
> [CLI's pages](#viewing-saved-documents-outside-the-cli) are the supported way
> to present saved documents.

If you want to display extractions and comparisons inside a web app, use the
Projections host. You can pick whichever layer fits how much UI you want to
build yourself:

- **Headless core** (`@githubnext/projections-host`) mounts the sandboxed
  renderer frames and manages all viewer state—progress, selection, comparison
  modes, settings, and renderer controls. You render the chrome yourself, so you
  choose exactly which controls to expose.
- **Default UI** (`@githubnext/projections-host/ui`) gives you a ready-made
  viewer built on the core with shadcn/ui. Its styles are scoped so it won't
  interfere with your page's CSS, and your page won't interfere with it.
- **VS Code UI** (`@githubnext/projections-host-vscode`) provides the same
  viewer using VS Code's native controls (VSCode Elements and codicons), wired
  to VS Code's `--vscode-*` variables so it matches the active webview theme.

Here is a minimal host built on the core alone that shows a side-by-side
comparison with search and no playback controls:

```tsx
import {ProjectionStage, useProjection} from '@githubnext/projections-host'

function Review({subject, renderer}) {
  const projection = useProjection({subject, projection: {id: 'deps', title: 'Dependencies'},
    renderers: [renderer], mode: 'side-by-side'})
  return <>
    <input aria-label="Find" value={projection.search} onChange={event => projection.setSearch(event.target.value)} />
    <ProjectionStage projection={projection} labels={{before: 'main', after: 'This pull request'}} />
  </>
}
```

A whole custom UI on the core alone, in plain elements, is the Storybook story
**Core / Custom host** (`tools/storybook/stories/core/custom-host.stories.tsx`):
the views and which controls show come from the core's view model, and the mode
and scope switches, playback, the Space shortcut and the summary's filter
toggles from its helpers, so it behaves as the default and VS Code UIs do
([the view model](host-core.md#the-view-model)).

For the full API reference, see the [host guide](host.md).

## Building commenting on projections

Projections doesn't store comments itself, but it gives your app everything
needed to anchor discussions to a projection—for example, during pull request
review. The same hooks also work for any other per-item data, such as lint
findings.

Every comment attaches to a _target_: an entity or relationship from a single
extraction, identified by its own ID and optionally one of its properties.

```ts
type ProjectionTarget = {
  kind: 'entity' | 'relationship'
  id: string                 // the item's ID in the extraction
  side: 'before' | 'after'   // which extraction of a comparison; 'after' for a single extraction
  path?: string              // a property: an RFC 6901 pointer into the item's data, such as '/owner'
}
```

Just like the left and right sides of a code diff, an item that was removed can
only be commented on `before`. Targets deliberately avoid change IDs and
presented rows, because those depend on the comparator and whichever pair of
revisions you're viewing. Alongside each comment, store the projection ID, the
revision, the target, and `targetDigest(engine, extraction, target)`. If a later
revision produces a different digest—or none at all—you know the comment is
outdated.

Selection works in both directions. When someone clicks an item, the host
reports `selection {rowId, targets, target?}`: every underlying item that row
represents (a renamed, split, or merged row represents more than one), plus the
specific property if they clicked one. Going the other way, calling
`selectTarget(target)` highlights that item across every pane and view, or lets
you know it isn't there by returning `{status: 'absent', reason}`.

To mark items that already have comments, pass `annotations`—each with a target
and an optional `count`, `label`, and `tone`. Renderers and built-in views draw
a badge on each matching item, and activating a badge selects the item and fires
`onAnnotationActivate`. Any annotations whose targets aren't present in the
current view are returned in `unplacedAnnotations`.

When you want to float a popover or comment thread next to what's selected,
`useProjectionAnchor(projection)` tracks the selected item's bounding box in
page coordinates as the user scrolls, resizes, or switches modes. For shareable
URLs, `encodeTarget(target)` and `decodeTarget(text)` convert targets to and
from URL-safe strings.

Putting those pieces together on the headless core looks like this:

```tsx
import {ProjectionStage, decodeTarget, encodeTarget, useProjection, useProjectionAnchor} from '@githubnext/projections-host'

function Discussed({subject, renderer, comments, onSelectTargets}) {
  const projection = useProjection({
    subject, projection: {id: 'deps', title: 'Dependencies'}, renderers: [renderer],
    annotations: comments.map(comment => ({target: comment.target, count: 1, tone: comment.resolved ? 'done' : 'attention'})),
    onSelectionChange: selection => onSelectTargets(selection?.targets ?? []),
    onAnnotationActivate: ({targets}) => onSelectTargets(targets),
  })
  const anchor = useProjectionAnchor(projection)
  // Show a comment's item, for example from a deep link: ?target=entity.after.payments
  const show = (text: string) => {
    const target = decodeTarget(text)
    return target ? projection.selectTarget(target) : undefined
  }
  return <>
    <ProjectionStage projection={projection} />
    {anchor && <div style={{position: 'fixed', left: anchor.x + anchor.width + 8, top: anchor.y}}>
      Comments on {projection.selection?.targets.map(encodeTarget).join(', ')}
    </div>}
  </>
}
```

Both the default UI and the VS Code UI accept the same `annotations`,
`onAnnotationActivate`, and `onSelectionChange` props. Selecting an item opens a
detail card anchored over the stage showing what changed field by field (with
each changed property selectable), where it appears in the code, and what it
connects to. You can append your own UI to the bottom of that card with
`renderDetails`, and point its source links wherever you like—such as a pull
request diff—using `evidenceLink(location, side)`. If you'd rather draw the
selection details yourself, pass `details="none"`.

## Commenting on a framed artifact

Everything above runs inside your own app. When you can't run our code in your
page, for example a code-review page that shows a projection someone published
in a sandboxed, cross-origin iframe, the page the CLI writes
(`projections compare --html`) speaks a small `postMessage` protocol instead:
the [embedding bridge](../contracts/embedding-bridge.md). Your page needs no
Projections package. It frames the file with `sandbox="allow-scripts"` alone,
says `hello`, and then:

- draws your comment counts as markers on the projection's items
  (`annotations`), and hears when someone activates one (`annotationActivate`);
- follows the selection (`selection`): an opaque `anchor` to store with a new
  comment, the item's plain-text `label`, and where it is drawn, to float your
  comment box beside it;
- shows a comment's item (`focus`), and tells you whether stored anchors are
  still there and unchanged (`query`, answered with `anchorStatus` and digests);
- takes your color mode and colors (`theme`), over any
  [theme](../runner/html-pages.md#theme) the page was written or linked with
  (its font families stay, since the message carries no fonts).

The artifact says nothing until your `hello`, answers only your page's origin,
and takes only colors, counts and anchors from it: no code, HTML or CSS crosses.
The contract's [security model](../contracts/embedding-bridge.md#security-model)
spells out what crosses and why. This is a whole embedder:

```html
<iframe id="projection" sandbox="allow-scripts" src="change.html" style="width: 100%; height: 600px"></iframe>
<p>Selected: <span id="selected">nothing</span> <button id="comment" disabled>Comment</button></p>
<ul id="comments"></ul>
<script>
  const frame = document.getElementById('projection')
  const comments = [] // {anchor, text}: store these wherever your comments live
  const send = (type, fields = {}) =>
    frame.contentWindow.postMessage({protocol: 'projections-embed', version: 1, type, ...fields}, '*')
  const markers = () => {
    const counts = new Map()
    for (const {anchor} of comments) counts.set(anchor, (counts.get(anchor) ?? 0) + 1)
    send('annotations', {items: [...counts].map(([anchor, count]) => ({anchor, count, state: 'open', label: `${count} comments`}))})
  }
  let selected = null
  let ready = false
  addEventListener('message', ({source, data}) => {
    // Only the frame you made, and only this protocol's messages.
    if (source !== frame.contentWindow || data?.protocol !== 'projections-embed' || data.version !== 1) return
    if (data.type === 'ready') {
      ready = true
      send('theme', {colorMode: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'})
      markers()
    }
    if (data.type === 'selection') {
      selected = data.anchor
      document.getElementById('selected').textContent = data.label ?? 'nothing' // text, never HTML
      document.getElementById('comment').disabled = !selected
    }
    if (data.type === 'annotationActivate') console.log('show the thread for', data.anchor)
  })
  document.getElementById('comment').onclick = () => {
    const text = prompt('Comment')
    if (!text || !selected) return
    comments.push({anchor: selected, text})
    const item = document.createElement('li')
    item.textContent = text
    item.onclick = () => send('focus', {anchor: item.dataset.anchor})
    item.dataset.anchor = selected
    document.getElementById('comments').append(item)
    markers()
  }
  // Say hello until the artifact is ready: a page that starts late (or a slow one) answers the next one.
  const greet = () => {
    if (ready) return
    send('hello')
    setTimeout(greet, 250)
  }
  frame.addEventListener('load', greet)
</script>
```

The frame's origin is opaque (it is sandboxed without `allow-same-origin`), so
your page posts to it with `'*'` and checks `event.source` to know a message is
the frame's. That is safe here: the messages you send hold only anchors, counts
and colors, never a comment's text. For a fuller page, with a comment sidebar,
popovers beside the selection, outdated comments and a theme picker, open
[`examples/embedding/embedder.html`](../../examples/embedding/README.md).
