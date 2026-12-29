// The parts of `ValueChange`: a value cut to its limit, and a list's change as the members it gained and lost.
import type {ReactNode} from 'react'
import type {ExactNumber} from '@githubnext/projections-schemas'
import {
  changedValue,
  declaredFont,
  identifier as identifierAttributes,
  isExactNumber,
} from '@githubnext/projections-renderer-sdk/presentation'
import type {ListMembers} from '../diff/lines.js'
import {ChangeSign} from './change-sign.js'
import {excerptAttribute} from '../cut.js'
import {breakable} from './breakable.js'
import {useValueWords} from './messages.js'
import {memberCuts} from './member-cuts.js'
import {cut, type Cut} from './value-cuts.js'

/**
 * The mark of a side that is an excerpt (`cutBoth`): its ellipsis stands for the start both sides share, left out to
 * show where they differ, which the `wrap-before-cut` check passes by (`excerptAttribute`) as it does a diff card's.
 */
export function excerptMark(side: Cut): {[excerptAttribute]?: ''} {
  return side.excerpt ? {[excerptAttribute]: ''} : {}
}

/** A list member `ValueChange` reads by name: a string, a number (an exact one too), a boolean or null. */
export type Scalar = string | number | boolean | null | ExactNumber
export const scalarList = (value: unknown): value is readonly Scalar[] =>
  Array.isArray(value) &&
  value.every(
    item => item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean' || isExactNumber(item),
  )

/** A list's change as the members it gained and lost: each removed one struck through, then each added one. */
export function MemberChange({
  members,
  variant,
  code,
  declared,
  limit,
  className,
}: {
  members: ListMembers
  variant: 'pills' | 'text'
  code: boolean
  /** The font the renderer declared for the values (`declaredFont`), when it gave one. */
  declared?: 'text' | 'code' | undefined
  limit: number | false
  className?: string | undefined
}) {
  const label = {...(code ? identifierAttributes : {}), ...declaredFont(declared)}
  const words = useValueWords()
  const pill = variant === 'pills'
  const cuts = memberCuts([...members.removed, ...members.added], limit)
  const member = (text: string, change: 'added' | 'removed', key: string) => {
    const Tag = change === 'removed' ? 'del' : 'ins'
    const side = cuts.get(text) ?? cut(text, limit)
    const {shown, whole} = side
    return (
      <Tag
        key={key}
        className={pill ? 'pk-change-pill' : 'pk-value-mark'}
        data-change={change}
        {...changedValue}
        title={whole}
        {...excerptMark(side)}
      >
        <span className="sr-only">{words[change][0]}</span>
        {!pill && <ChangeSign change={change} className="pk-value-sign" />}
        <span className={pill ? 'pk-label' : undefined} {...label}>
          {/* Broken only between its words, as every value is (paperless-ngx trial F-ada7b9547114). */}
          {breakable(shown, {title: whole})}
        </span>
        {words[change][1] && <span className="sr-only">{words[change][1]}</span>}
      </Tag>
    )
  }
  return (
    <span className={`pk-value-change${className ? ` ${className}` : ''}`} data-members="" {...(pill ? {} : {'data-variant': 'text'})}>
      {members.removed.map((text, index) => member(text, 'removed', `removed-${index}`))}
      {members.added.map((text, index) => member(text, 'added', `added-${index}`))}
    </span>
  )
}

/**
 * An item a list gained or lost, marked where it stands in its list (`listChange`): in its change's hue, struck through
 * when removed, with its sign (its change's icon) so the change never rests on hue alone. `sign` false continues an item a line
 * break split, whose sign its first part showed, and `end` false is a part a later one continues: the words assistive
 * technology hears before the item (`value.added`, `value.removed`) go with its first part, and any after it with its
 * last.
 */
export function ListChangeMark({
  change,
  sign = true,
  end = true,
  children,
}: {
  change: 'added' | 'removed'
  sign?: boolean
  end?: boolean
  children: ReactNode
}) {
  const words = useValueWords()
  const Tag = change === 'removed' ? 'del' : 'ins'
  return (
    <Tag className="pk-value-mark" data-change={change} {...changedValue}>
      {sign && (
        <>
          <span className="sr-only">{words[change][0]}</span>
          <ChangeSign change={change} className="pk-value-sign" />
        </>
      )}
      {children}
      {end && words[change][1] && <span className="sr-only">{words[change][1]}</span>}
    </Tag>
  )
}
