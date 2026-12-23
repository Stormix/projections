# Renderer kit: scope switches

When the host switches between the Changes scope and All, a renderer moves its
picture from the old view to the new one rather than jumping. The `scope-switch`
check fails a renderer that declares the Changes scope (`changesScope`) when an
item in view jumps to its new place in one frame. It reads an item's place from
its box: the item jumps when its box crosses to its new place in one frame, both
its sides along the way it moves, so an arrow whose end sweeps past its start
(which stops its box's near side there in a frame) still moves.

## The page glides by default

The kit's shell measures the page as the host's new scope arrives and, once the
renderer has drawn it, moves each block from where it was to where it is:

- A block both views draw glides to its new place, carrying what it holds.
- A block only the new view draws fades in where it goes, or opens out of the
  closed fold that presented it (`data-entity-aliases`).
- A block only the old view drew fades out where it was, or closes into the fold
  that now presents it. The glide draws a copy of it, inert and hidden from
  assistive technology, after React has removed it. The copies cannot widen the
  document: a wide departing table row stays within the page's scrollable width
  instead of zooming out a phone's viewport.

A list folded with `useFolds` and `Fold`, a `DataTable`, a `Group`, or any other
HTML a renderer lays out with CSS gets this with no code of its own. The glide
runs on the graph canvas's clock: it takes longer the farther its farthest block
travels (`viewChangeDuration`), and under the host's reduced motion the new view
lands at once.

A `DataTable`'s horizontal scroll box follows its rows as they glide into place,
shrinking or growing, without changing the layout of what follows it. A row
restored to a growing table fades in only once the box has grown over it.

On a large page, past 4,000 elements, the glide looks inside the blocks that are
or hold an item (`data-entity-id`) or a fold (`data-entity-aliases`), and inside
other blocks only as far as the rest of those 4,000 allows. What it doesn't look
inside, such as a card's fields, moves with the block that holds it, so every
item still glides, and an item that arrives in such a block fades in.

## A picture you lay out yourself

The page glide can't see inside a picture you lay out yourself, such as an SVG
canvas, a packing, or absolutely placed cards. Move it yourself:

```tsx
const target = useMemo(() => ({circles, view}), [circles, view])
const {circles: drawn, view: shown} = useScopeMorph(target, props, morph, travel).frame
```

- `morph(from, to, mix)` returns the frame `mix` (0 to 1) of the way between two
  of your frames. Fade in what only `to` draws with `arrivalPresence`, and keep
  drawing what only `from` draws, fading it out with `departurePresence`.
- `travel(from, to)` says how far the farthest thing drawn moves, in CSS px,
  which sets how long the move takes.
- When the layout for a new scope arrives later, as one laid out in the
  background does, use `useViewMorph(frame, view, morph, options)` instead,
  keyed on the scope the drawn layout was laid out for.

Spread the SDK's `ownViewChange` onto the picture's root, so the page glide
leaves what is inside it alone, as `GraphCanvas` does. If part of the picture
draws the new scope a render or more after the switch, call
`useScopeLanding(pending)` while it does: the page glide waits until it has
drawn.

### Arrows stay square while they move

A route the kit drew square (runs across and along the page joined by turns)
must stay square in every frame. The `link-shape` check reads every frame of the
move, and the routes at rest in both scopes, and fails a renderer whose routes
are square at rest when one turns diagonal while it moves. Move routes with the
kit, never by blending their points:

- `morphRoute(from, to, mix)` moves a square route corner by corner, a jog only
  one route has widening out of its run, and draws each frame with standard
  quarter turns.
- `followEndpoints(route, source, target)` carries a route with its cards, run
  by run, so it stays square and attached to both.
- Where `routesMorph(from, to)` is false (say, one route leaves its card
  downward and the other across, or out of its other face), draw the route
  again: on its old course, carried with its cards, before halfway, and on its
  new one after, at `redrawPresence(mix)`.

A route you hold as SVG path data reads back with `pathSpline(d)`.

### Labels and sizes don't pop

The `scope-switch` check reads more than where things go. It fails a move in
which:

- inside a picture you move yourself (under `ownViewChange`), something takes
  its new width or height in one frame while its place moves (a card that grows,
  or a route that's redrawn wider). The page glide moves what CSS lays out by
  its place alone, so it isn't read there;
- a label hides and shows again, or shows and hides again (a label may come or
  go once, with its relationships);
- a label hops along its arrow: one step much longer than the steps around it;
- something in view that only the old scope drew vanishes in one frame, rather
  than fading out or leaving the view. A drawing of the same item another way (a
  relationship drawn between other rows) counts as still drawn, and so does an
  element still drawn that stops naming its item (`data-entity-id` taken off).

`GraphCanvas` places each move's labels once, keeps a label it showed at the
start until the move lands, and carries each pill along its arrow, so its labels
pass. A renderer that draws its own labels on a moving picture marks each one
with `data-projections-label="<key>"`, a key that stays the same across both
scopes, so the check can follow it. Settle what is shown for the whole move
rather than deciding it frame by frame: a label dropped where a frame is crowded
comes back a frame later.

Keep the view where it was while the picture moves. A stage that refits or
scrolls to the new layout's opening view in one frame jumps every card with it,
however smoothly the cards move within the stage.
