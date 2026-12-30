// The Swift SDK's generated contract files (packages/extractors/sdk-swift/Sources/ProjectionsExtractor/Generated): the
// contract's constants, as a public caseless `Contract` enum's static lets in Swift's lowerCamelCase, its shared
// messages, as internal ones `Words.say` fills, and the token estimator's weight tables. Written with four-space
// indents, as the SDK's own code is.
import {commented, constantName, header, literal, weightsHeader} from '../contract.mjs'

export const swiftRoot = 'packages/extractors/sdk-swift/Sources/ProjectionsExtractor'
export const swiftGenerated = `${swiftRoot}/Generated`

/** Where the extension conformance harness's sources are: the `ProjectionsExtractorTesting` module. */
const testingRoot = 'packages/extractors/sdk-swift/Sources/ProjectionsExtractorTesting'

/** The messages the extension conformance harness says, in its own module. */
const testingMessage = /^extension[A-Z]/u

/** The widest a generated comment line is, as the repository's own code wraps them. */
const COMMENT_WIDTH = 120

/** `text` as Swift documentation at `indent`: `///` lines, wrapped, Markdown kept, as DocC reads it. */
export function documentation(text, indent) {
  const one = `${indent}/// ${text}`
  if (one.length <= COMMENT_WIDTH) return [one]
  return commented(text, `${indent}/// `)
}

/** `text` as a Swift string literal: `\`, `"` and control characters escaped, as Swift escapes them. */
export function swiftString(text) {
  let escaped = ''
  for (const character of text) {
    const code = character.codePointAt(0)
    if (character === '\\') escaped += '\\\\'
    else if (character === '"') escaped += '\\"'
    else if (character === '\n') escaped += '\\n'
    else if (character === '\r') escaped += '\\r'
    else if (character === '\t') escaped += '\\t'
    else if (code < 0x20 || code === 0x7f) escaped += `\\u{${code.toString(16)}}`
    else escaped += character
  }
  return `"${escaped}"`
}

/** The longest piece of a weight table one string literal holds, so each line stays inside the comment width. */
const WEIGHT_PIECE_CHARS = 100

/** `text` in pieces of at most `size` characters, never splitting a surrogate pair. */
function pieces(text, size) {
  const parts = []
  for (let at = 0; at < text.length;) {
    let end = Math.min(at + size, text.length)
    const code = text.charCodeAt(end - 1)
    if (end < text.length && code >= 0xd800 && code <= 0xdbff) end--
    parts.push(text.slice(at, end))
    at = end
  }
  return parts
}

/** `text` in a multi-line string literal's content: `\`, `"""` and control characters escaped. */
const multilineContent = text => swiftString(text).slice(1, -1).replaceAll('\\"', '"').replaceAll('"""', '\\"""')

/**
 * `static let name = text` at `indent`: on one line when it fits, else as a multi-line string literal whose lines end
 * with `\`, which joins them without a line break, each wrapped between words.
 */
export function stringConstant(declaration, text, indent) {
  const one = `${indent}${declaration} = ${swiftString(text)}`
  if (one.length <= COMMENT_WIDTH) return [one]
  const inner = `${indent}    `
  const width = COMMENT_WIDTH - inner.length - 2
  const lines = []
  let line = ''
  for (const word of multilineContent(text).split(/(?<= )/u)) {
    if (line && line.length + word.length > width) {
      lines.push(line)
      line = word
    } else line += word
  }
  lines.push(line)
  return [
    `${indent}${declaration} = """`,
    ...lines.map((piece, index) => `${inner}${piece}${index < lines.length - 1 ? '\\' : ''}`),
    `${inner}"""`,
  ]
}

/** A caseless enum holding `members`, a blank line between each. */
const caseless = (declaration, docs, members) => [
  ...docs,
  `${declaration} {`,
  ...members.flatMap((lines, index) => [...(index ? [''] : []), ...lines]),
  '}',
  '',
]

export function swift(contract, weights) {
  return {
    [`${swiftGenerated}/Contract.swift`]: [
      `// ${header}`,
      '',
      ...caseless(
        'public enum Contract',
        documentation("The extractor SDK contract's constants and limits, which every SDK shares.", ''),
        contract.constants.map(constant => [
          ...documentation(constant.description, '    '),
          ...(typeof constant.value === 'string'
            ? stringConstant(`public static let ${constantName('swift', constant.name)}`, constant.value, '    ')
            : [`    public static let ${constantName('swift', constant.name)}: Int = ${literal(constant)}`]),
        ]),
      ),
    ],
    [`${swiftGenerated}/Messages.swift`]: [
      `// ${header}`,
      '',
      ...caseless(
        'enum Messages',
        documentation('The shared protocol messages, each with `{placeholder}`s that `Words.say` fills.', ''),
        contract.messages.map(message => [
          ...documentation(`Said when ${message.when}.`, '    '),
          ...stringConstant(`static let ${message.name}`, message.template, '    '),
        ]),
      ),
    ],
    [`${testingRoot}/Generated/Messages.swift`]: [
      `// ${header}`,
      '',
      ...caseless(
        'enum Messages',
        documentation('The shared protocol messages the extension conformance harness says, each with `{placeholder}`s.', ''),
        contract.messages
          .filter(message => testingMessage.test(message.name))
          .map(message => [
            ...documentation(`Said when ${message.when}.`, '    '),
            ...stringConstant(`static let ${message.name}`, message.template, '    '),
          ]),
      ),
    ],
    [`${swiftGenerated}/TokenWeights.swift`]: [
      `// ${weightsHeader}`,
      '',
      ...caseless(
        'enum TokenWeights',
        documentation("The token estimator's versions and their weight tables, which every SDK shares.", ''),
        [
          [
            ...documentation('Each token estimator version and its weight table, as JSON, oldest first.', '    '),
            `    static let tables: [(version: String, json: String)] = [${weights
              .map(([version]) => `(${swiftString(version)}, table${version})`)
              .join(', ')}]`,
          ],
          ...weights.map(([version, table]) => [
            ...documentation(`Version ${version}'s weight table, as JSON.`, '    '),
            `    private static let table${version} = [`,
            ...pieces(table, WEIGHT_PIECE_CHARS).map(piece => `        ${swiftString(piece)},`),
            '    ].joined()',
          ]),
        ],
      ),
    ],
  }
}
