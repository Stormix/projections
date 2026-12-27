// What else changed in a changed declaration, listed under its signature: each changed field, old value before new.

import {Fragment, useMemo} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {identifier, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {BreakableText, Code, Fact, Facts, Replacement, Text} from '@githubnext/projections-renderer-kit/react'
import {formatValue} from '@githubnext/projections-renderer-kit'
import {dataChanges} from './model.js'
import {showsMethodChange} from './route-pill.js'
import {isStrings} from './contract-shapes.js'
import {dataChangeLimit} from './constants.js'

/** The `data` fields that hold words (a description, why a path is computed); every other field holds code. */
const proseFields = new Set([
  'description',
  'summary',
  'title',
  'reason',
  'deprecated',
  'notes',
  'comment',
  'documentation',
  'docs',
  'tags',
])

/**
 * Whether a changed field's value is code, set in monospace: a declaration's data is code (its contract, a route's
 * options and pipelines, a module), but for the fields that hold words.
 */
export function fieldIsCode(path: string): boolean {
  return path.startsWith('contract.') || !proseFields.has(path.slice(path.lastIndexOf('.') + 1))
}

/**
 * A changed value as text: an empty string quoted, so it still reads, a nonempty list of strings joined (a route's
 * plugs, its pipelines), and anything else as the kit writes it (`formatValue`: itself, a literal or its shape), never
 * as JSON; nothing only for a side without the field.
 */
function valueText(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (value === '') return '""'
  if (isStrings(value) && value.length) return value.join(', ')
  return formatValue(value)
}

/**
 * A changed field's two values as text (`valueText`), each string quoted where the two would otherwise read alike, as
 * the kit's `formatChange` quotes them: an exact number and its digits as a string read `9223372036854775807 →
 * "9223372036854775807"`, and an empty string and two quotes `"" → "\"\""`.
 */
function valueTexts(before: unknown, after: unknown): {before: string | undefined; after: string | undefined} {
  const texts = {before: valueText(before), after: valueText(after)}
  if (texts.before === undefined || texts.after === undefined || texts.before !== texts.after) return texts
  const quoted = (value: unknown, text: string) => (typeof value === 'string' ? JSON.stringify(value) : text)
  return {before: quoted(before, texts.before), after: quoted(after, texts.after)}
}

/**
 * One field's old value struck through, an arrow, then its new value, as the kit's `ValueChange variant="text"` draws
 * them. They are marked as parts of the row's change (`data-change-hue`), like the signature's runs. The kit marks its
 * values as changed items (`data-change`), and the kit's nesting rule would then draw the row as one holding changes, with
 * a neutral edge and band.
 */
function FieldChange({before, after, code}: {before: string | undefined; after: string | undefined; code: boolean}) {
  const label = code ? identifier : {}
  const was = before !== undefined && (
    <del className="pk-value-mark" data-change-hue="removed">
      <span className="sr-only">was </span>
      <span {...label}>{code ? <BreakableText text={before} /> : before}</span>
    </del>
  )
  const now = after !== undefined && (
    <ins className="pk-value-mark" data-change-hue="added">
      <span className="sr-only">{before !== undefined ? ', now ' : 'now '}</span>
      <span {...label}>{code ? <BreakableText text={after} /> : after}</span>
    </ins>
  )
  // Both values: the kit's replacement in text, `old → new` where they fit and the new one under the old (↳) where not.
  if (was !== false && now !== false) {
    return <Replacement text className="pk-value-change" attributes={{'data-variant': 'text'}} was={was} now={now} />
  }
  return (
    <span className="pk-value-change" data-variant="text">
      {was}
      {now}
    </span>
  )
}

/**
 * What else changed in a changed declaration, under its signature: each changed `data` field (`dataChanges`) as its
 * path and its old value struck through before the new one, so a change the signature doesn't show (a description, an
 * attribute, a union its parameter's alias names gaining a member) is still visible. Contract fields that can't be shown
 * as values are named in one `contract` fact (`details changed: supertypes`). Its colours follow the row's `emphasis`;
 * an unchanged row (whose values may differ within a volatile tolerance) lists nothing. A route whose method alone
 * changed (`methods`, shown by its pills) leaves out the field that only says so.
 */
export function DataChanges({
  row,
  emphasis,
  methods,
  presentation,
}: {
  row: EntityChange<Entity>
  emphasis: number
  methods?: {was?: string | undefined; now?: string | undefined} | undefined
  /** The row's presentation fields (`presentationFields`), which never show as changes. */
  presentation?: ReadonlySet<string> | undefined
}) {
  const {before, after, status} = row
  const {was, now} = methods ?? {}
  const changes = useMemo(() => {
    const all = before && after && status !== 'unchanged' ? dataChanges(before, after, presentation) : []
    return was === undefined || now === undefined ? all : all.filter(change => !showsMethodChange(change, was, now))
  }, [before, after, status, was, now, presentation])
  if (!changes.length) return null
  const more = changes.length - dataChangeLimit
  return (
    <>
      <Facts labelFont="code" label="Other changes" className="api-data-changes">
        {changes.slice(0, more > 1 ? dataChangeLimit : changes.length).map(change => (
          // A path can name several changes (two union members gained), each listed once.
          <Fact key={JSON.stringify([change.path, change.before, change.after, change.details])} label={change.path} emphasis={emphasis}>
            {change.details ? (
              <Text variant="meta">
                details changed:{' '}
                {change.details.map((path, index) => (
                  <Fragment key={path}>
                    {index > 0 && ', '}
                    <Code>{path}</Code>
                  </Fragment>
                ))}
                {change.more !== undefined && change.more > 0 ? ` and ${change.more} more` : ''}
              </Text>
            ) : (
              <FieldChange code={fieldIsCode(change.path)} {...valueTexts(change.before, change.after)} />
            )}
          </Fact>
        ))}
      </Facts>
      {more > 1 && (
        <Text variant="meta" as="p">
          and {more} more changed fields
        </Text>
      )}
    </>
  )
}
