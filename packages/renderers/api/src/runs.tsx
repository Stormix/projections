import {Fragment, type ReactNode} from 'react'
import {changedValue, keyed} from '@githubnext/projections-renderer-sdk/presentation'
import {textSegments, touchingReplacement} from '@githubnext/projections-renderer-kit'
import {BreakableText, ReplacedBy} from '@githubnext/projections-renderer-kit/react'
import {parameterBreaks, partsAt} from './parts.js'
import {drawnInline, type Segment, type Token} from './signature.js'

/** The text of the run after `index`, or nothing after the last (see `BreakableText`'s `next`). */
const nextText = (runs: readonly {text: string}[], index: number) => runs.at(index + 1)?.text ?? ''

/** Each kind of changed run of a signature's inline diff, as its element: struck where removed, marked where added. */
const segmentTags = {removed: 'del', added: 'ins'} as const

/**
 * A changed run cut into the white space it starts and ends with and the text between, which its mark covers. White
 * space carries nothing that changed, and marked, it runs the mark up against the unchanged token beside it (an added
 * `"trunk-3c12p" | ` against the `"trunk-4c1p"` after it), so it is drawn unmarked. A run of white space alone keeps its
 * mark, or its change wouldn't show.
 */
function markedSpan(text: string): {before: string; marked: string; after: string} {
  const marked = text.trim()
  if (!marked) return {before: '', marked: text, after: ''}
  const start = text.indexOf(marked)
  return {before: text.slice(0, start), marked, after: text.slice(start + marked.length)}
}

/**
 * Whether a changed run's text is one token of several segments (`"trunk-3c8p"`, `categoryId`): the kit keeps such a
 * token whole on its line in text of several tokens (`pk-token`), but alone in its run it would break inside, so the
 * run keeps it whole itself (`api-token`).
 */
const oneToken = (text: string) => !/\s/u.test(text) && textSegments(text).length > 1

/** A changed run, its text in its mark and the white space at its edges outside it (`markedSpan`), breaking as one run. */
function Changed({text, next, mark}: {text: string; next: string; mark: (children: ReactNode) => ReactNode}) {
  const {before, marked, after} = markedSpan(text)
  return (
    <>
      {before && (
        <span>
          <BreakableText text={before} next={`${marked}${after}${next}`} />
        </span>
      )}
      {mark(
        oneToken(marked) ? (
          <span className="api-token">
            <BreakableText text={marked} next={`${after}${next}`} />
          </span>
        ) : (
          <BreakableText text={marked} next={`${after}${next}`} />
        ),
      )}
      {after && (
        <span>
          <BreakableText text={after} next={next} />
        </span>
      )}
    </>
  )
}

/**
 * One run of a merged signature: plain when in both revisions or a quiet separator (`Segment.quiet`), struck where
 * removed, marked where added, and marked in the moved hue where a parameter moved. An added run straight after the
 * removed run it replaces, touching it (`touchingReplacement`), follows the kit's arrow (`ReplacedBy`), so `u32`
 * replaced by `u8` reads as two values, not `u32u8`.
 */
export const segmentElement = (segment: Segment, index: number, segments: readonly Segment[]) => {
  const next = nextText(segments, index)
  if (segment.kind === 'same' || segment.quiet) {
    return (
      <span key={index}>
        <BreakableText text={segment.text} next={next} />
      </span>
    )
  }
  if (segment.kind === 'moved') {
    return (
      <Changed
        key={index}
        text={segment.text}
        next={next}
        mark={children => (
          <mark className="api-moved" data-change-hue="moved" {...changedValue}>
            {children}
          </mark>
        )}
      />
    )
  }
  const Tag = segmentTags[segment.kind]
  const changed = <Changed text={segment.text} next={next} mark={children => <Tag data-change-hue={segment.kind}>{children}</Tag>} />
  if (!replacesTouching(segment, segments[index - 1])) return <Fragment key={index}>{changed}</Fragment>
  return (
    <Fragment key={index}>
      <ReplacedBy />
      {changed}
    </Fragment>
  )
}

/** Whether `segment` is added text straight after the removed text it replaces, both struck or marked, touching it. */
function replacesTouching(segment: Segment, previous: Segment | undefined): boolean {
  if (segment.kind !== 'added' || segment.quiet || previous?.kind !== 'removed' || previous.quiet) return false
  return touchingReplacement(previous.text, segment.text)
}

/**
 * Runs that wrap first between parameters (`parameterBreaks`): each part between break points is one unit, which moves
 * to the next line whole, and wraps inside only when it alone is too long, where the kit's `BreakableText` breaks it.
 * Between two parts is the space or line break they were cut at, so the next overload still starts its own line. Runs
 * with no break point are drawn as they are.
 */
function Parts<T extends {text: string}>({runs, draw}: {runs: readonly T[]; draw: (runs: readonly T[]) => ReactNode}) {
  const text = runs.map(run => run.text).join('')
  const breaks = parameterBreaks(text)
  if (!breaks.length) return draw(runs)
  const separators = breaks.map(at => text.charAt(at))
  return keyed(partsAt(runs, breaks), part => part.map(run => run.text).join('')).map(([key, part], index) => (
    <Fragment key={key}>
      {index > 0 && separators[index - 1]}
      <span className="api-part">{draw(part)}</span>
    </Fragment>
  ))
}

/** A plain signature, wrapping between its parameters. */
export function Plain({text}: {text: string}) {
  return <Parts runs={[{text}]} draw={runs => <BreakableText text={runs.map(run => run.text).join('')} />} />
}

/** How a run of a revision is drawn, for its key. */
const tokenState = (token: Token) => {
  if (token.moved) return 'moved'
  if (token.changed) return 'changed'
  return 'same'
}

/** A revision's runs, marking the ones the other revision lacks, and the parameters that moved. */
export function Marked({tokens}: {tokens: Token[]}) {
  return (
    <Parts
      runs={tokens}
      draw={part =>
        // Each run knows the one after it, so a line breaks between runs only where the whole part may (`BreakableText`).
        keyed(part, token => `${tokenState(token)}:${token.text}`).map(([key, token], index) => {
          const next = nextText(part, index)
          if (token.changed) {
            const mark = (children: ReactNode) => (token.moved ? <mark className="api-moved">{children}</mark> : <mark>{children}</mark>)
            return <Changed key={key} text={token.text} next={next} mark={mark} />
          }
          return (
            <span key={key}>
              <BreakableText text={token.text} next={next} />
            </span>
          )
        })
      }
    />
  )
}

/** Merged runs, wrapping between parameters; a moved parameter is drawn at its After place only (`drawnInline`). */
export function Segments({segments}: {segments: readonly Segment[]}) {
  return <Parts runs={segments.filter(drawnInline)} draw={part => part.map(segmentElement)} />
}
