// The Elixir SDK's generated contract files (packages/extractors/sdk-elixir/lib/projections): the contract's constants,
// as the public `Projections.Contract` module's functions, its shared messages, as the templates `Projections.Words.say/2`
// fills, and the token estimator's weight tables. Written as `mix format` writes them, which the SDK's check holds them
// to; nothing here needs Elixir to generate.
import {header, literal, snake, weightsHeader} from '../contract.mjs'

export const elixirRoot = 'packages/extractors/sdk-elixir/lib/projections'

/** The widest line `mix format` leaves as it is, its default `line_length`. */
export const ELIXIR_LINE = 98

/** `text` as an Elixir string literal: a JSON string literal is one, once `#{` can't interpolate. */
export const elixirString = text => JSON.stringify(text).replaceAll('#{', '\\#{')

/** `text` with what a documentation heredoc would read otherwise escaped: a backslash, `#{` and `"""`. */
export const escaped = text => text.replaceAll('\\', '\\\\').replaceAll('#{', '\\#{').replaceAll('"""', '\\"""')

/**
 * `text` as a documentation heredoc's lines (`@doc """`, the text wrapped between words, `"""`) at `indent`, escaped
 * as the heredoc would otherwise read it.
 */
export function heredoc(attribute, text, indent) {
  return [`${indent}${attribute} """`, ...wrapped(escaped(text), indent), `${indent}"""`]
}

/** `text` as a Markdown list item at `indent`, wrapped between words, each line after the first indented under it. */
export function listItem(text, indent) {
  return wrapped(text, `${indent}  `).map((line, index) => (index ? line : `${indent}* ${line.slice(indent.length + 2)}`))
}

/** `text`'s paragraphs (split on blank lines) wrapped between words to fit a line at `indent`; a blank line between. */
export function wrapped(text, indent) {
  return text.split(/\n\s*\n/u).flatMap((paragraph, index) => {
    const lines = index ? [''] : []
    let line = ''
    for (const word of paragraph.split(/\s+/u).filter(Boolean)) {
      if (line && indent.length + line.length + 1 + word.length > ELIXIR_LINE) {
        lines.push(`${indent}${line}`)
        line = word
      } else line = line ? `${line} ${word}` : word
    }
    if (line) lines.push(`${indent}${line}`)
    return lines
  })
}

/** A constant's typespec: a string, or a whole number. */
const spec = ({value}) => (typeof value === 'string' ? 'String.t()' : 'non_neg_integer()')

/** `key: value` in a keyword list or map at `indent`, broken after the key as `mix format` breaks a long one. */
function pair(key, value, indent, last) {
  const end = last ? '' : ','
  const line = `${indent}${key}: ${value}${end}`
  return line.length <= ELIXIR_LINE ? [line] : [`${indent}${key}:`, `${indent}  ${value}${end}`]
}

export function elixir(contract, weights) {
  return {
    [`${elixirRoot}/contract.ex`]: [
      `# ${header}`,
      'defmodule Projections.Contract do',
      ...heredoc('@moduledoc', "The extractor SDK contract's constants and limits, which every SDK shares.", '  '),
      ...contract.constants.flatMap(constant => [
        '',
        ...heredoc('@doc', constant.description, '  '),
        `  @spec ${snake(constant.name)}() :: ${spec(constant)}`,
        `  def ${snake(constant.name)}, do: ${literal(constant)}`,
      ]),
      'end',
      '',
    ],
    [`${elixirRoot}/messages.ex`]: [
      `# ${header}`,
      'defmodule Projections.Messages do',
      '  @moduledoc false',
      '',
      '  # The shared protocol messages, by name, each with `{placeholder}`s that `Projections.Words.say/2` fills.',
      '  @templates %{',
      ...contract.messages.flatMap((message, index) => [
        ...wrapped(`Said when ${message.when}.`, '    # '),
        ...pair(snake(message.name), elixirString(message.template), '    ', index === contract.messages.length - 1),
      ]),
      '  }',
      '',
      '  @doc false',
      '  def template(name), do: Map.fetch!(@templates, name)',
      'end',
      '',
    ],
    [`${elixirRoot}/token_weights.ex`]: [
      `# ${weightsHeader}`,
      'defmodule Projections.TokenWeights do',
      '  @moduledoc false',
      '',
      '  # Each token estimator version and its weight table, as JSON, oldest first.',
      '  @doc false',
      '  def tables do',
      '    [',
      ...weights.flatMap(([version, table], index) => [
        `      {${elixirString(version)},`,
        `       ${elixirString(table)}}${index === weights.length - 1 ? '' : ','}`,
      ]),
      '    ]',
      '  end',
      'end',
      '',
    ],
  }
}
