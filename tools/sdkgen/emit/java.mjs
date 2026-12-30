// The Java SDK's generated contract files (packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/
// projections/extractor): the contract's constants, as a public `Contract` class's `static final` fields, its shared
// messages, as package-private ones the SDK's `Words.say` fills, and the token estimator's weight tables. Java 17, as
// the SDK targets.
import {header, literal, screaming, weightsHeader} from '../contract.mjs'
import {javadoc} from './java-docs.mjs'

export const javaRoot = 'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor'
export const javaPackage = 'com.githubnext.projections.extractor'

/** The longest piece a weight table is written in: Java holds a string constant in at most 65,535 bytes of UTF-8. */
const WEIGHT_PIECE_CHARS = 16 * 1024

/** The messages the JSON package says itself, which it can't read from the SDK's package-private `Messages`. */
const jsonMessages = ['numberNotFinite']

/** The messages the extension conformance harness says, in its own package and artifact. */
const testingMessages = [
  'extensionLostItem',
  'extensionChangedItem',
  'extensionChangedSchema',
  'extensionNotDeterministic',
  'extensionAmbiguousPreviousId',
  'wellFormedItemField',
  'wellFormedNesting',
  'wellFormedNumber',
  'wellFormedDeclarations',
  'wellFormedMissingInputCount',
  'wellFormedMissingInput',
  'wellFormedMissingInputTwice',
]

/** Where the extension conformance harness's sources are: the `projections-extractor-testing` artifact. */
const testingRoot = 'packages/extractors/sdk-java/extractor-testing/src/main/java/com/githubnext/projections/extractor/testing'

/** A constant's Java type: a string, or a whole number (every size fits an `int`). */
const javaType = ({value}) => (typeof value === 'string' ? 'String' : 'int')

/** A generated file: the header, its package, and one class with its members. */
const file = (space, docs, declaration, members, heading = header) => [
  `// ${heading}`,
  `package ${space};`,
  '',
  ...docs,
  `${declaration} {`,
  ...members,
  '}',
  '',
]

/** A class's members: the constants, a blank line between each, and the private constructor no one calls. */
const members = (name, constants) => [
  ...constants.flatMap((lines, index) => [...(index ? [''] : []), ...lines]),
  '',
  `    private ${name}() {}`,
]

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

export function java(contract, weights) {
  const messages = (names, access) =>
    contract.messages
      .filter(message => !names || names.includes(message.name))
      .map(message => [
        ...javadoc(`Said when ${message.when}.`, '    '),
        `    ${access}static final String ${screaming(message.name)} = ${JSON.stringify(message.template)};`,
      ])
  return {
    [`${javaRoot}/Contract.java`]: file(
      javaPackage,
      javadoc("The extractor SDK contract's constants and limits, which every SDK shares.", ''),
      'public final class Contract',
      members(
        'Contract',
        contract.constants.map(constant => [
          ...javadoc(constant.description, '    '),
          `    public static final ${javaType(constant)} ${screaming(constant.name)} = ${literal(constant)};`,
        ]),
      ),
    ),
    [`${javaRoot}/Messages.java`]: file(
      javaPackage,
      javadoc('The shared protocol messages, each with `{placeholder}`s that `Words.say` fills.', ''),
      'final class Messages',
      members('Messages', messages(undefined, '')),
    ),
    [`${javaRoot}/json/JsonMessages.java`]: file(
      `${javaPackage}.json`,
      javadoc('The shared protocol messages the JSON package says, each with `{placeholder}`s it fills.', ''),
      'final class JsonMessages',
      members('JsonMessages', messages(jsonMessages, '')),
    ),
    [`${testingRoot}/Messages.java`]: file(
      `${javaPackage}.testing`,
      javadoc('The shared protocol messages the extension conformance harness says, each with `{placeholder}`s it fills.', ''),
      'final class Messages',
      members('Messages', messages(testingMessages, '')),
    ),
    [`${javaRoot}/TokenWeights.java`]: file(
      javaPackage,
      javadoc("The token estimator's versions and their weight tables, which every SDK shares.", ''),
      'final class TokenWeights',
      members('TokenWeights', [
        [
          ...javadoc('Each token estimator version and its weight table, as JSON, oldest first.', '    '),
          '    static final String[][] TABLES = {',
          ...weights.flatMap(([version, table]) => [
            `        {${JSON.stringify(version)}, String.join(`,
            '            "",',
            ...pieces(table, WEIGHT_PIECE_CHARS).map(
              (piece, index, all) => `            ${JSON.stringify(piece)}${index < all.length - 1 ? ',' : ''}`,
            ),
            '        )},',
          ]),
          '    };',
        ],
      ]),
      weightsHeader,
    ),
  }
}
