// Reading what an embedding page sends (docs/contracts/embedding-bridge.md): the artifact's whole trust boundary for the
// embedder's messages. Anything that isn't exactly a known message of this version, within the caps, is `undefined`,
// and the bridge ignores it.
import {
  annotationsMax,
  anchorMaxLength,
  capabilitiesMax,
  capabilityMaxLength,
  embeddingProtocol,
  embeddingVersion,
  queryAnchorsMax,
} from './constants.js'
import {annotation, isRecord, isText, list, only, requestId, themeColors, tokens} from './fields.js'
import type {EmbedderMessage} from './protocol.js'

const envelopeKeys = ['protocol', 'version', 'type'] as const

type Parser = (record: Record<string, unknown>) => EmbedderMessage | undefined

const parsers: Readonly<Record<EmbedderMessage['type'], {keys: readonly string[]; parse: Parser}>> = {
  hello: {
    keys: ['capabilities'],
    parse({capabilities}) {
      if (capabilities === undefined) return {type: 'hello', capabilities: []}
      const named = list(capabilities, capabilitiesMax, value => (isText(value, capabilityMaxLength) ? value : undefined))
      return named && {type: 'hello', capabilities: named}
    },
  },
  annotations: {
    keys: ['items'],
    parse({items}) {
      const parsed = list(items, annotationsMax, annotation)
      return parsed && {type: 'annotations', items: parsed}
    },
  },
  focus: {
    keys: ['anchor', 'id'],
    parse({anchor, id}) {
      const request = requestId(id)
      if (request === undefined || !isText(anchor, anchorMaxLength)) return undefined
      return {type: 'focus', anchor, ...request}
    },
  },
  query: {
    keys: ['anchors', 'id'],
    parse({anchors, id}) {
      const request = requestId(id)
      const parsed = list(anchors, queryAnchorsMax, value => (isText(value, anchorMaxLength) ? value : undefined))
      if (request === undefined || parsed === undefined) return undefined
      return {type: 'query', anchors: parsed, ...request}
    },
  },
  theme: {
    keys: ['colorMode', 'colors', 'tokens'],
    parse(message) {
      const {colorMode, colors, tokens: given} = message
      // A message carries `colors` or `tokens`, never both, even one of them present as `undefined`.
      const both = Object.hasOwn(message, 'colors') && Object.hasOwn(message, 'tokens')
      if ((colorMode !== 'light' && colorMode !== 'dark') || both) return undefined
      if (colors !== undefined) {
        const checked = themeColors(colors)
        return checked && {type: 'theme', colorMode, colors: checked}
      }
      if (given === undefined) return {type: 'theme', colorMode}
      const parsed = tokens(given)
      return parsed && {type: 'theme', colorMode, tokens: parsed}
    },
  },
}

const isMessageType = (type: unknown): type is EmbedderMessage['type'] => typeof type === 'string' && Object.hasOwn(parsers, type)

/**
 * The embedder's message in `data`, or `undefined` when it isn't one: not an envelope of this protocol and version, a
 * type this version doesn't know, a field the type doesn't have, or a value of the wrong shape or over its cap.
 */
export function parseEmbedderMessage(data: unknown): EmbedderMessage | undefined {
  if (!isRecord(data) || data.protocol !== embeddingProtocol || data.version !== embeddingVersion) return undefined
  const {type} = data
  if (!isMessageType(type)) return undefined
  const parser = parsers[type]
  if (!only(data, [...envelopeKeys, ...parser.keys])) return undefined
  return parser.parse(data)
}
