// The Ruby SDK's generated files (packages/extractors/sdk-ruby/lib/githubnext/projections): the contract's constants,
// as constants of `GitHubNext::Projections`, its shared messages, as the templates `Messages.say` fills, and the token
// estimator's weight tables. Ruby 3.3, as the gem requires, written as its own code is, with frozen string literals.
import {header, literal, screaming, snake, weightsHeader} from '../contract.mjs'
import {rubyComment, rubyString} from './ruby-text.mjs'

export const rubyRoot = 'packages/extractors/sdk-ruby/lib/githubnext/projections'

/** The opening every generated file shares: its header, the magic comment, and the modules it is inside. */
export const rubyOpening = heading => ['# frozen_string_literal: true', '', `# ${heading}`, '', 'module GitHubNext', '  module Projections']

/** The closing of the modules `rubyOpening` opens. */
export const rubyClosing = ['  end', 'end', '']

export function ruby(contract, weights) {
  return {
    [`${rubyRoot}/contract.rb`]: [
      ...rubyOpening(header),
      ...contract.constants.flatMap((constant, index) => [
        ...(index ? [''] : []),
        ...rubyComment(constant.description, '    '),
        `    ${screaming(constant.name)} = ${literal(constant)}`,
      ]),
      '',
      ...rubyComment('The shared protocol messages, by name, each with `{placeholder}`s that `Messages.say` fills.', '    '),
      '    module Messages',
      '      TEMPLATES = {',
      ...contract.messages.flatMap(message => [
        ...rubyComment(`Said when ${message.when}.`, '        '),
        `        ${snake(message.name)}: ${rubyString(message.template)},`,
      ]),
      '      }.freeze',
      '    end',
      ...rubyClosing,
    ],
    [`${rubyRoot}/token_weights.rb`]: [
      ...rubyOpening(weightsHeader),
      ...rubyComment("The token estimator's versions and their weight tables, as JSON, oldest first.", '    '),
      '    module TokenWeights',
      '      TABLES = {',
      ...weights.map(([version, table]) => `        ${rubyString(version)} => ${rubyString(table)},`),
      '      }.freeze',
      '    end',
      ...rubyClosing,
    ],
  }
}
