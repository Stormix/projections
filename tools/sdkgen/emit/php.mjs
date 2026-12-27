// The PHP SDK's generated contract files (packages/extractors/sdk-php/src): the contract's constants, as a `Contract`
// class's typed constants, its shared messages, as `Messages`'s, which the SDK's `Words::say` fills, and the token
// estimator's weight tables. PHP 8.3, as the SDK targets: its typed class constants.
import {header, literal, screaming, weightsHeader} from '../contract.mjs'
import {phpdoc, phpString} from './php-docs.mjs'

export const phpRoot = 'packages/extractors/sdk-php/src'
export const phpNamespace = 'GitHubNext\\Projections\\Extractor'

/** A constant's PHP type: a string, or a whole number (every size is one). */
const phpType = ({value}) => (typeof value === 'string' ? 'string' : 'int')

/** A constant's value as PHP: a string as a single-quoted literal, a size as a multiple of KiB or MiB. */
const value = constant => (typeof constant.value === 'string' ? phpString(constant.value) : literal(constant))

/** A generated file: the header, strict types, its namespace, and one declaration with its members. */
export const phpFile = (space, body, heading = header) => [
  '<?php',
  '',
  `// ${heading}`,
  '',
  'declare(strict_types=1);',
  '',
  `namespace ${space};`,
  '',
  ...body,
  '',
]

/** A class of constants: its documentation, its constants with a blank line between each, and no constructor to call. */
const constants = (docs, declaration, members) => [
  ...docs,
  declaration,
  '{',
  ...members.flatMap((lines, index) => [...(index ? [''] : []), ...lines]),
  '',
  '    private function __construct() {}',
  '}',
]

export function php(contract, weights) {
  return {
    [`${phpRoot}/Contract.php`]: phpFile(
      phpNamespace,
      constants(
        phpdoc("The extractor SDK contract's constants and limits, which every SDK shares.", ''),
        'final class Contract',
        contract.constants.map(constant => [
          ...phpdoc(constant.description, '    '),
          `    public const ${phpType(constant)} ${screaming(constant.name)} = ${value(constant)};`,
        ]),
      ),
    ),
    [`${phpRoot}/Messages.php`]: phpFile(
      phpNamespace,
      constants(
        phpdoc('The shared protocol messages, each with `{placeholder}`s that `Words::say` fills.', '', ['@internal']),
        'final class Messages',
        contract.messages.map(message => [
          ...phpdoc(`Said when ${message.when}.`, '    '),
          `    public const string ${screaming(message.name)} = ${phpString(message.template)};`,
        ]),
      ),
    ),
    [`${phpRoot}/TokenWeights.php`]: phpFile(
      phpNamespace,
      constants(
        phpdoc("The token estimator's versions and their weight tables, which every SDK shares.", '', ['@internal']),
        'final class TokenWeights',
        [
          [
            ...phpdoc('Each token estimator version and its weight table, as JSON, oldest first.', '    ', [
              '@var list<array{string, string}>',
            ]),
            '    public const array TABLES = [',
            ...weights.map(([version, table]) => `        [${phpString(version)}, ${phpString(table)}],`),
            '    ];',
          ],
        ],
      ),
      weightsHeader,
    ),
  }
}
