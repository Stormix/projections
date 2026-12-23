// The text-cut page's script (text-cuts.spec.ts bundles it): a group whose title is longer than its band, as the kit
// draws it, and boxes that cut their text with a CSS ellipsis, so the `wrap-before-cut` measure runs on them.
import {createElement as h} from 'react'
import {flushSync} from 'react-dom'
import {createRoot} from 'react-dom/client'
import {textCuts} from '../../testing/src/measure/text-cuts.js'
import {CardGrid, ContentView, EntityCard, Group} from '../src/react/layout-components.js'
import {Fact, Facts} from '../src/react/facts.js'
import {ValueChange} from '../src/react/diff-components.js'
import {ValueList} from '../src/react/value-list.js'
import {densityCut} from '../src/cut.js'
import {Identifier} from '../src/react/components.js'
import {Comparing} from '../src/react/shell/frame.js'
import {BreakableText} from '../src/react/breakable.js'
import {textNodes, wordBreaks} from '../../testing/src/measure/text-breaks.js'
import {unpaddedText} from '../../testing/src/measure/frames/padding.js'
import {Field, Fields} from '../src/react/fields.js'
import '../react.css'

/** How the page's long-word change is given (`showLongWordChange`). */
type LongWordKind = 'value' | 'list' | 'members' | 'shared-endings' | 'later-words' | 'shared-suffix'

declare global {
  var showCuts: (width: number) => void
  var showZoomedCuts: (scale: number) => void
  var cuts: () => ReturnType<typeof textCuts>
  var titleLines: () => number
  var showDigest: (width: number) => void
  var showSignature: (width: number | 'max-content') => void
  var signatureWidths: () => {humps: number; whole: number}
  var signatureLines: () => string[]
  var showChange: (width: number) => void
  var changeBreaks: () => ReturnType<typeof wordBreaks>
  var showWrappedSummaries: (synthetic: boolean) => void
  var digestBox: () => {width: number; whole: number; shown: string; breaks: number}
  var showSignatureChange: (width: number) => void
  var showCutIdentifier: (width: number) => void
  var showLongWordChange: (width: number, kind?: LongWordKind) => void
  var visiblePills: () => string[]
  var cutWords: () => string[]
  var unpadded: () => ReturnType<typeof unpaddedText>
  var showMeta: (width: number) => void
  var metaBoxes: () => {
    text: string
    lines: number
    clipped: boolean
    height: number
    below: boolean
    inset: number
    iconBeside: boolean | undefined
    statusOffset: number
    actionsOffset: number
  }[]
}

/** An action pinned by its digest, as GitHub Actions names a container step. */
export const pinnedAction = 'docker://prominfra/prombench:master@sha256:6c415b0ea1c1d843a782fcc27976fefa1cc9032eb17e997cf94a1ba400f5d24b'

/** A title of words, as a scheduled task names itself, longer than a phone's band. */
export const longTitle = 'Refresh upcoming and missing episodes from every configured metadata provider'

const container = document.getElementById('root')
if (!container) throw new Error('The page has no #root')
const root = createRoot(container)

/** A box that cuts its text on one line with an ellipsis, as a renderer's own CSS might. */
const cut = (className: string, text: string, extra: Record<string, string> = {}) =>
  h(
    'div',
    {
      className,
      style: {width: '120px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
      ...extra,
    },
    text,
  )

globalThis.showCuts = width => {
  flushSync(() => {
    root.render(
      h(
        'div',
        {className: 'pk', style: {width}},
        h(ContentView, {
          children: [
            h(Group, {key: 'group', title: longTitle, children: h('p', null, 'Body')}),
            cut('words', 'Optimize the media library database'),
            cut('word', 'ChapterImagesExtractionTaskWorkerQueue'.toLowerCase()),
            cut('status', 'Modified in the configured environment', {'data-projections-surface': 'status'}),
            cut('dense', 'Refresh upcoming and missing episodes', densityCut('Refresh upcoming and missing episodes')),
            cut('untitled', 'Refresh upcoming and missing series', {'data-projections-cut': 'density'}),
            cut('short-title', 'Clean the cache directory', {'data-projections-cut': 'density', title: 'x'}),
            h('p', {key: 'script', className: 'script'}, 'Clean the transcode…'),
            h('p', {key: 'script-nested'}, h(BreakableText, {text: 'Load configured implementation…'})),
            h(
              'p',
              {key: 'script-nested-dense', ...densityCut('Load configured implementation details')},
              h(BreakableText, {text: 'Load configured implementation…'}),
            ),
            h('p', {key: 'placeholder', className: 'placeholder'}, 'body?: {…} (multipart/form-data)'),
            // SVG: a middle cut on one line is reported; a diff card's excerpt of a long change is not.
            h(
              'svg',
              {key: 'svg', width: 300, height: 40},
              h('text', {x: 0, y: 14}, 'Refresh…missing episodes'),
              h('text', {x: 0, y: 32, 'data-projections-excerpt': ''}, '…prefix.prefix.new'),
            ),
            h('p', {key: 'start', className: 'start', ...densityCut('Clean the transcode directory')}, '…transcode directory'),
          ],
        }),
      ),
    )
  })
}

/**
 * Two boxes cut on one line in a stage zoomed by `scale` (a transform): one whose first word fits its box, so it could
 * wrap, and one whose first word alone is wider than it, so it couldn't, whatever the zoom.
 */
globalThis.showZoomedCuts = scale => {
  flushSync(() => {
    root.render(
      h(
        'div',
        {className: 'pk', style: {transform: `scale(${scale})`, transformOrigin: '0 0'}},
        cut('fits', 'Optimize the media library database'),
        cut('wide', 'Chapterimagesextractiontaskworker queue'),
      ),
    )
  })
}

globalThis.cuts = () => textCuts()
globalThis.titleLines = () => {
  const title = document.querySelector('.pk-group-label')
  if (!title) return 0
  const range = document.createRange()
  range.selectNodeContents(title)
  return new Set([...range.getClientRects()].filter(box => box.width > 0).map(box => Math.round(box.top))).size
}

/** A function's signature, longer than `valueChangeLimit`, whose return type changed: as an app-modules renderer shows one. */
export const signatureChange = {
  before: 'function preloadCode(pathname: string): Promise<void>',
  after: 'function preloadCode(pathname: string, options?: {signal?: AbortSignal}): Promise<void>',
}

/** The signature's change as a fact of a full-width card, in code, with the kit's default limit (sveltekit trial). */
globalThis.showSignatureChange = width => {
  flushSync(() => {
    root.render(
      h(
        'div',
        {className: 'pk', style: {width}},
        h(ContentView, {
          children: h(EntityCard, {
            id: 'preloadCode',
            label: 'preloadCode',
            titleFont: 'code',
            selected: false,
            onSelect: () => undefined,
            children: h(Facts, {
              children: h(Fact, {label: 'signature', font: 'code', children: h(ValueChange, {font: 'code', ...signatureChange})}),
            }),
          }),
        }),
      ),
    )
  })
}

/**
 * Cards in a grid whose field's value is an identifier with a segment longer than the value's column
 * (`apiregistration.`), as a Helm chart's API service names its version: the segment is set whole and cut short.
 */
globalThis.showCutIdentifier = width => {
  const card = (id: string) =>
    h(EntityCard, {
      key: id,
      id,
      kind: 'Resource',
      label: 'APIService',
      titleFont: 'code',
      subtitle: `${id}-apiservice.yaml`,
      subtitleFont: 'code',
      selected: false,
      onSelect: () => undefined,
      children: h(Fields, {
        children: [
          h(Field, {key: 'version', name: 'apiVersion', children: h(Identifier, null, 'apiregistration.k8s.io/v1')}),
          h(Field, {
            key: 'enabled',
            name: 'enabled by',
            children: h(Identifier, null, '.Capabilities.APIVersions.Has "apiregistration.k8s.io/v1"'),
          }),
        ],
      }),
    })
  flushSync(() => {
    root.render(
      h(
        'div',
        {className: 'pk', style: {width}},
        h(ContentView, {children: h(CardGrid, {children: ['custom-metrics', 'external-metrics'].map(card)})}),
      ),
    )
  })
}

/**
 * A change between two values that are one long word each, differing only at its end (a generated name, a key): the
 * word is set whole and cut at its line's end, so drawn whole the two would read alike.
 */
globalThis.showLongWordChange = (width, kind = 'value') => {
  const word = 'q'.repeat(60)
  const [before, after] = [`${word}1`, `${word}2`]
  // As a value; as a list's one member replaced (its gained and lost members, `MemberChange`), inferred or supplied; and
  // as two members replaced whose starts tell them apart (After @zachshallbetter's review of #960).
  const sides = {
    value: {before, after},
    list: {before: [before], after: [after]},
    members: {members: {removed: [before], added: [after]}},
    'shared-endings': {members: {removed: [`namea${before}`, `nameb${before}`], added: [`namea${after}`, `nameb${after}`]}},
    // Members that also differ in a later short word, whose nearest neighbour differs only there (Copilot review of #960).
    'later-words': {before: [`${before} one`, `${before} two`], after: [`${after} one`, `${after} two`]},
    // Members whose excerpts differ only past a second long word (Copilot review of #960).
    'shared-suffix': {
      members: {
        removed: [`namea${before}${'r'.repeat(60)}x`, `nameb${before}${'r'.repeat(60)}y`],
        added: [`namea${after}${'r'.repeat(60)}x`, `nameb${after}${'r'.repeat(60)}y`],
      },
    },
  }[kind]
  flushSync(() => {
    root.render(
      h(
        'div',
        {className: 'pk', style: {width}},
        h(ContentView, {
          children: h(EntityCard, {
            id: 'key',
            label: 'key',
            selected: false,
            onSelect: () => undefined,
            children: h(Facts, {
              children: h(Fact, {
                label: 'value',
                font: 'code',
                children: h(ValueChange, {font: 'code', ...sides}),
              }),
            }),
          }),
        }),
      ),
    )
  })
}

/** Each change pill's text as drawn: the characters no box inside the pill cuts off (`pk-unbreakable`). */
globalThis.visiblePills = () =>
  [...document.querySelectorAll('.pk-change-pill')].map(pill => {
    const range = document.createRange()
    let shown = ''
    for (const node of textNodes(pill)) {
      if (node.parentElement?.closest('.sr-only')) continue
      for (let offset = 0; offset < node.data.length; offset++) {
        range.setStart(node, offset)
        range.setEnd(node, offset + 1)
        const box = range.getBoundingClientRect()
        const middle = box.left + box.width / 2
        let drawn = box.width > 0
        for (let clip = node.parentElement; drawn && clip && clip !== pill; clip = clip.parentElement) {
          if (getComputedStyle(clip).overflowX === 'visible') continue
          const edge = clip.getBoundingClientRect()
          drawn = middle >= edge.left && middle <= edge.right
        }
        if (drawn) shown += node.data.charAt(offset)
      }
    }
    return shown
  })

/** The words set whole and cut short (`pk-unbreakable`), as their text runs past their box. */
globalThis.cutWords = () =>
  [...document.querySelectorAll('.pk-unbreakable-text')].flatMap(word =>
    word.scrollWidth > word.clientWidth + 0.5 ? [word.textContent] : [],
  )

globalThis.unpadded = () => unpaddedText()

/**
 * Groups with meta in a comparison, each reserving its status cell: a short code title with a few words of meta, as a
 * command line's renderer describes each command (vite trial), and a long title with longer meta.
 */
globalThis.showMeta = width => {
  const modified = {status: 'modified'} as const
  flushSync(() => {
    root.render(
      h(
        Comparing,
        {value: true},
        h(
          'div',
          {className: 'pk', style: {width}},
          h(ContentView, {
            children: [
              h(Group, {
                key: 'build',
                title: 'build',
                titleFont: 'code',
                meta: 'build for production',
                change: modified,
                children: h('p', null, 'Body'),
              }),
              h(Group, {
                key: 'options',
                title: 'Shared options',
                meta: 'options every command accepts',
                change: modified,
                children: h('p', null, 'Body'),
              }),
              h(Group, {key: 'long', title: longTitle, meta: 'Scheduled task triggers', change: modified, children: h('p', null, 'Body')}),
              h(Group, {
                key: 'longer',
                title: 'serve',
                titleFont: 'code',
                meta: 'start a dev server in the current directory, watching every configured root for changes',
                change: modified,
                children: h('p', null, 'Body'),
              }),
              // A command's title, with its icon, longer than a phone's band: it wraps beside the icon.
              h(Group, {
                key: 'command',
                title: 'parcel report shipments.json --late-only',
                titleFont: 'code',
                icon: 'command',
                meta: 'late shipments',
                change: modified,
                children: h('p', null, 'Body'),
              }),
              // An action as tall as the kit's buttons, taller than the title's line: centred on it all the same.
              h(Group, {
                key: 'actions',
                title: 'Releases',
                meta: 'tagged on main',
                actions: h('button', {type: 'button', className: 'pk-button'}, 'Expand all'),
                change: modified,
                children: h('p', null, 'Body'),
              }),
            ],
          }),
        ),
      ),
    )
  })
}

/** The boxes of an element's text, one per line part. */
const textBoxes = (element: Element) => {
  const range = document.createRange()
  range.selectNodeContents(element)
  return [...range.getClientRects()].filter(box => box.width > 0)
}

/**
 * Each group's meta: its text, how many lines it is drawn on, whether it is cut, its height, whether it is under its
 * title rather than beside it, and how far its text starts from the title's.
 */
globalThis.metaBoxes = () =>
  [...document.querySelectorAll('.pk-group-meta')].map(meta => {
    const lines = textBoxes(meta)
    const title = meta.parentElement?.querySelector('.pk-group-label')
    const words = title ? textBoxes(title) : []
    const below = words.length > 0 && Math.min(...lines.map(box => box.top)) >= Math.max(...words.map(box => box.bottom)) - 0.5
    // The title's first line beside its icon, not under it.
    const icon = meta.parentElement?.querySelector('.pk-group-icon')?.getBoundingClientRect()
    const iconBeside = icon && words.length > 0 ? Math.min(...words.map(box => box.top)) < icon.bottom : undefined
    // How far the status cell's middle is from the heading's: 0 where the band's first line is centred as a band of one
    // line is, the meta under it taking no part.
    const header = meta.closest('.pk-group-header')
    const heading = header?.querySelector('.pk-group-title')?.getBoundingClientRect()
    const middle = (box: DOMRect) => (box.top + box.bottom) / 2
    const status = header?.querySelector('.pk-group-status')?.getBoundingClientRect()
    const statusOffset = status && heading ? middle(status) - middle(heading) : Number.NaN
    // So for an action, where the group has one.
    const action = header?.querySelector('.pk-group-actions button')?.getBoundingClientRect()
    const actionsOffset = action && heading ? middle(action) - middle(heading) : 0
    return {
      text: meta.textContent,
      lines: new Set(lines.map(box => Math.round(box.top))).size,
      clipped: meta.scrollWidth > meta.clientWidth + 0.5,
      height: meta.getBoundingClientRect().height,
      below,
      inset: Math.min(...lines.map(box => box.left)) - Math.min(...words.map(box => box.left)),
      iconBeside,
      statusOffset,
      actionsOffset,
    }
  })

globalThis.showDigest = width => {
  flushSync(() => {
    root.render(h('div', {className: 'pk', style: {width}}, h('p', null, h(Identifier, null, pinnedAction))))
  })
}

globalThis.digestBox = () => {
  const box = document.querySelector('.pk-hash')
  const text = box?.querySelector('.pk-unbreakable-text')
  if (!(box instanceof HTMLElement) || !(text instanceof HTMLElement)) return {width: 0, whole: 0, shown: '', breaks: -1}
  return {width: box.getBoundingClientRect().width, whole: text.scrollWidth, shown: text.textContent, breaks: wordBreaks().length}
}

/** A Python signature's parameter, as pydantic's core schema names one (trial F-9c5358ce04be). */
export const parameter = 'function: WithInfoValidatorFunction'

globalThis.showSignature = width => {
  flushSync(() => {
    root.render(h('div', {className: 'pk', style: {width}}, h('p', {className: 'signature'}, h(Identifier, null, parameter))))
  })
}

/**
 * The widths the signature takes on one line, as this browser's fonts draw it: through its type's first humps
 * (`function: WithInfoValidator`) and whole, each with its identifier's own padding and border.
 */
globalThis.signatureWidths = () => {
  globalThis.showSignature('max-content')
  const box = document.querySelector('.signature .pk-identifier')
  const nodes = textNodes(box ?? document.body)
  const [first] = nodes
  if (!box || !first) return {humps: 0, whole: 0}
  const range = document.createRange()
  range.selectNodeContents(box)
  const text = range.getBoundingClientRect().width
  const chrome = box.getBoundingClientRect().width - text
  // The humps end where `Function` starts, in whichever of the identifier's text nodes holds it.
  let left = parameter.indexOf('Function')
  const end = nodes.find(node => {
    if (left <= node.data.length) return true
    left -= node.data.length
    return false
  })
  range.setStart(first, 0)
  range.setEnd(end ?? first, left)
  return {humps: range.getBoundingClientRect().width + chrome, whole: text + chrome}
}

/** The signature's text on each line it is drawn on, from where its characters are drawn. */
globalThis.signatureLines = () => {
  const lines = new Map<number, string>()
  const range = document.createRange()
  for (const node of textNodes(document.querySelector('.signature') ?? document.body)) {
    for (let offset = 0; offset < node.data.length; offset++) {
      range.setStart(node, offset)
      range.setEnd(node, offset + 1)
      const box = range.getBoundingClientRect()
      if (!box.width) continue
      const top = Math.round(box.top)
      lines.set(top, `${lines.get(top) ?? ''}${node.data.charAt(offset)}`)
    }
  }
  return [...lines.entries()].toSorted(([a], [b]) => a - b).map(([, text]) => text.trim())
}

/** A Helm value's change in a narrow card, as a Kubernetes chart's card draws one (paperless-ngx trial F-ada7b9547114). */
globalThis.showChange = width => {
  const change = h(ValueChange, {code: true, before: '.Values.serviceMonitor.enabled', after: '.Values.metrics.serviceMonitor.enabled'})
  const card = h(EntityCard, {
    id: 'webhook',
    label: 'MutatingWebhookConfiguration',
    titleFont: 'code',
    kind: 'Resource',
    selected: false,
    onSelect: () => undefined,
    children: h(Facts, {
      children: [
        h(Fact, {key: 'condition', label: 'condition', font: 'code', children: change}),
        // A list's members as text, as a settings renderer draws them (paperless-ngx trial F-ada7b9547114).
        h(Fact, {
          key: 'parsers',
          label: 'parsers',
          font: 'code',
          children: h(ValueChange, {
            variant: 'text',
            code: true,
            before: ['paperless.settings.CONVERT_BINARY', 'paperless.settings.CONVERT_TMPDIR'],
            after: ['paperless.settings.CONVERT_TMPDIR'],
          }),
        }),
        // Sides that are lists, stacked: each item read on its own, not one side as one word (`alpha|beta`).
        h(Fact, {
          key: 'stages',
          label: 'stages',
          children: h(ValueChange, {
            before: h(ValueList, {label: 'Before', layout: 'stack', items: ['alpha', 'beta'].map(label => ({key: label, label}))}),
            after: h(ValueList, {label: 'After', layout: 'stack', items: ['alpha', 'gamma'].map(label => ({key: label, label}))}),
          }),
        }),
      ],
    }),
  })
  flushSync(() => {
    root.render(h('div', {className: 'pk', style: {width}}, h(ContentView, {children: h(CardGrid, {children: card})})))
  })
}

globalThis.changeBreaks = () => wordBreaks()

/**
 * Two cards, each with its label wrapped onto two lines under the same wrap key, as the graph canvas draws a summary
 * card that is presentation only (`data-graph-synthetic`) or, without `synthetic`, lines no card holds.
 */
globalThis.showWrappedSummaries = (synthetic: boolean) => {
  const label = (id: string, lines: readonly string[], index: number) => {
    const card = synthetic ? ` data-graph-synthetic="${id}"` : ''
    const spans = lines.map((line, at) => `<tspan x="0" dy="${at ? 16 : 0}" data-projections-wrap="label">${line}</tspan>`)
    return `<g${card} transform="translate(0 ${index * 60 + 20})"><text>${spans.join('')}</text></g>`
  }
  document.body.innerHTML = `<svg width="300" height="140">${[
    label('transitive:a', ['2 more packages, 1 ', 'still installed'], 0),
    label('transitive:b', ['2 more packages, 3 ', 'still installed'], 1),
  ].join('')}</svg>`
}
