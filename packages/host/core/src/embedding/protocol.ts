// The embedding bridge's messages (docs/contracts/embedding-bridge.md): what a page that frames a self-contained
// Projections artifact sends it, and what the artifact sends back. Every message is one envelope,
// `{protocol: 'projections-embed', version: 1, type, ...fields}`; `parseEmbedderMessage` (parse.ts) reads the embedder's.
import type {AnnotationTone, ColorMode} from '@githubnext/projections-renderer-sdk/protocol'
import {embeddingProtocol, embeddingVersion, type themeColorKeys} from './constants.js'

/** A key of a `theme` message's `colors`: one of a theme seed's mode's colors. */
export type EmbeddingThemeColorKey = (typeof themeColorKeys)[number]
/** A `theme` message's `colors`, keyed as a theme seed's mode is (`background`, `text`, …). */
export type EmbeddingThemeColors = Partial<Record<EmbeddingThemeColorKey, string>>

/**
 * What the artifact can do for an embedder, as its `ready` lists them. `theme-colors`: its `theme` takes `colors`, keyed
 * as a theme seed's mode is, as well as the deprecated `tokens`.
 */
export const embeddingCapabilities = ['selection', 'annotations', 'focus', 'query', 'theme', 'theme-colors'] as const
/** One of `embeddingCapabilities`. */
export type EmbeddingCapability = (typeof embeddingCapabilities)[number]

/** How a comment thread on an item stands, which picks its marker's tone. */
export const annotationStates = ['open', 'resolved', 'outdated'] as const
/** One of `annotationStates`. */
export type AnnotationState = (typeof annotationStates)[number]

/** The marker tone each state draws in: open threads ask for attention, resolved ones are done, outdated ones recede. */
export const annotationStateTones: Readonly<Record<AnnotationState, AnnotationTone>> = {
  open: 'attention',
  resolved: 'done',
  outdated: 'subtle',
}

/** A marker the embedder asks the artifact to draw on an item. */
export interface EmbeddingAnnotation {
  anchor: string
  /** How many, for example comments; at most the renderer protocol's `annotationCount`. */
  count?: number
  state?: AnnotationState
  /** A short accessible description, such as `2 comments`: plain text, never a comment's body. */
  label?: string
}

/** A message from the embedding page. */
export type EmbedderMessage =
  | {type: 'hello'; capabilities: string[]}
  | {type: 'annotations'; items: EmbeddingAnnotation[]}
  | {type: 'focus'; anchor: string; id?: string}
  | {type: 'query'; anchors: string[]; id?: string}
  | ({type: 'theme'; colorMode: ColorMode} & (
      | {
          /** The embedder's colors, keyed as a theme seed's mode is (`background`, `text`, …); never beside `tokens`. */
          colors?: EmbeddingThemeColors
          tokens?: never
        }
      | {
          colors?: never
          /** @deprecated Its colors by design token names (`bgColor-default`, …): send `colors` instead. */
          tokens?: Record<string, string>
        }
    ))

/** A rectangle in the artifact's viewport, CSS px. */
export interface EmbeddingRect {
  x: number
  y: number
  width: number
  height: number
}

/** Whether an anchor's item is in the artifact, and why not. */
export interface AnchorStatus {
  anchor: string
  present: boolean
  /**
   * Why it isn't: `projection`, another projection's anchor; `item`, no such item on that side; `side`, a `before`
   * anchor in a single revision; `property`, the item has no such property; `invalid`, not an anchor at all.
   */
  reason?: 'projection' | 'item' | 'side' | 'property' | 'invalid'
  /** The item's (or property's) digest, `sha256:…`, to store beside a comment and compare later. */
  digest?: string
}

/** A message to the embedding page. */
export type ArtifactMessage =
  | {
      type: 'ready'
      capabilities: EmbeddingCapability[]
      projection: {id: string; title: string}
      /** The commits the artifact presents: `after` for one revision, `before` and `after` for a comparison. */
      revisions: {before?: string; after?: string}
    }
  | {type: 'selection'; anchor: string | null; anchors: string[]; label: string | null; rect: EmbeddingRect | null}
  | {type: 'anchorStatus'; id?: string; items: AnchorStatus[]}
  | {type: 'annotationActivate'; anchor: string; anchors: string[]}

/** A message as it is posted: in its envelope. */
export type Envelope<M> = M & {protocol: typeof embeddingProtocol; version: typeof embeddingVersion}

/** `message` in its envelope. */
export function envelope<M extends {type: string}>(message: M): Envelope<M> {
  return {protocol: embeddingProtocol, version: embeddingVersion, ...message}
}
