// The font of a value in the kit's key-value lists (`Facts`, `Fields`): the list's, shared with its rows, and a value
// set as code.
import {createContext, type ReactNode} from 'react'
import {identifier as identifierAttributes} from '@githubnext/projections-renderer-sdk/presentation'
import {BreakableText} from './breakable.js'
import type {TextFont} from './type.js'

/** The font of the values in the `Facts` (or `Fields`) around a row: its `valueFont`. */
export const ValueFontContext = createContext<TextFont>('text')

/**
 * The font the renderer declared for the values of the `Facts` (or `Fields`) around a row, its `valueFont` when given:
 * a row's value is then marked with it (`declaredFont`), so the `code-font` check takes it at its word.
 */
export const DeclaredValueFontContext = createContext<TextFont | undefined>(undefined)

/** The font of the labels in the `Facts` around a row: its `labelFont`. */
export const LabelFontContext = createContext<TextFont>('text')

/**
 * A row's label in its list's font: a code label (a data key, `stripeSubscriptionId`) wraps between its words
 * (`BreakableText`), as a code value does, so a long one gives way in the labels' column rather than pushing its value
 * out of the card.
 */
export const labelIn = (font: TextFont, label: ReactNode): ReactNode =>
  font === 'code' && typeof label === 'string' ? <BreakableText text={label} /> : label

/**
 * A value set as code: marked as an identifier, in the monospace font, and, as text, wrapping only between its words
 * and separators (`BreakableText`), never inside a word.
 */
export function codeValue(content: ReactNode): ReactNode {
  return <span {...identifierAttributes}>{typeof content === 'string' ? <BreakableText text={content} /> : content}</span>
}

/** The font a component sets: the one its caller gave, else the UI font (`text`). */
export const fontOr = (font: TextFont | undefined): TextFont => font ?? 'text'

/**
 * The font a component's caller declared: its `font`, or `code` from the older `code` prop; none when it gave neither,
 * so the component's default isn't taken for a declaration (see `declaredFont`).
 */
export const declaredFontOf = (font: TextFont | undefined, code: boolean): TextFont | undefined => font ?? (code ? 'code' : undefined)
