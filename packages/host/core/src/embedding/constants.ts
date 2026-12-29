// The embedding bridge's limits (docs/contracts/embedding-bridge.md): every string, list and map an embedding page sends
// is capped, so a message can never make the artifact do unbounded work or hold unbounded data.

/** The protocol's name, in every envelope's `protocol`. */
export const embeddingProtocol = 'projections-embed'

/** The protocol version this bridge speaks, in every envelope's `version`; a message of another version is ignored. */
export const embeddingVersion = 1

/**
 * The longest anchor accepted, in characters: an encoded target with its projection ID. The bridge never sends a longer
 * one (an item whose ID is that long, percent-encoded, has no anchor), so every anchor it sends can be sent back.
 */
export const anchorMaxLength = 4096

/** The most annotations one `annotations` message carries; a longer list refuses the message. */
export const annotationsMax = 5000

/** The most anchors one `query` asks about; a longer list refuses the message. */
export const queryAnchorsMax = 1000

/** The longest request `id` echoed back with an answer, in characters. */
export const requestIdMaxLength = 64

/** The most capabilities a `hello` names. */
export const capabilitiesMax = 16
/** The longest capability a `hello` names, in characters. */
export const capabilityMaxLength = 32

/** The most entries in a `theme` message's `tokens`. */
export const themeTokensMax = 64
/** The keys a `theme` message's `colors` may have: a theme seed's colors, without its font families. */
export const themeColorKeys = ['background', 'text', 'muted', 'border', 'accent', 'focus'] as const
/** The longest token name in a `theme` message's `tokens`, in characters. */
export const themeTokenNameMaxLength = 64
/** The longest token value in a `theme` message's `tokens`, in characters. */
export const themeTokenValueMaxLength = 64
/**
 * The CSS color functions a `theme` token's value may be written with (CSS Color 4): besides `#` hex and a named color,
 * the forms the browser resolves to sRGB.
 */
export const themeColorFunctions = ['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color'] as const
/** What a `theme` token's value may never contain: a reference to another value, a computation, or the text color. */
export const themeColorRefusals = ['var(', 'url(', 'attr(', 'env(', 'calc(', 'currentcolor'] as const
/**
 * The CSS-wide keywords, which `CSS.supports('color', …)` accepts but which name no color of their own (a canvas ignores
 * them): a `theme` token's value may not be one.
 */
export const cssWideKeywords = ['inherit', 'initial', 'unset', 'revert', 'revert-layer'] as const

/** The longest selection label sent to the embedder, in characters; a longer one is cut and ends with an ellipsis. */
export const selectionLabelMaxLength = 200

/** The most anchors a `selection` or `annotationActivate` lists: a row that stands for more (a merge) lists the first ones. */
export const selectionAnchorsMax = 32

/** The most messages from the embedder taken in one `inboundWindowMs` window; the rest are dropped. */
export const inboundMessagesMax = 120
/** The window `inboundMessagesMax` counts in, ms. */
export const inboundWindowMs = 1000
