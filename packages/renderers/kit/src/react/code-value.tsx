// A value set whole as code: a `ValueList` item in the code font, or a side of a `ValueChange` drawn as text.
import type {ReactNode} from 'react'
import {declaredFont, identifier as identifierAttributes} from '@githubnext/projections-renderer-sdk/presentation'

/**
 * A value that is code from its first character to its last (an identifier, a version, a path), set in the code font
 * (`identifier`) and marked `pk-code-value`, so a mark that strikes it can take its font (facts.css, "One straight
 * strike over code"). Prose with inline code in it (`Prose`) is not one: its words keep the prose font.
 */
export function CodeValue({
  children,
  title,
  declared,
}: {
  children: ReactNode
  title?: string | undefined
  /** Whether the renderer declared it code (`declaredFont`), for the `code-font` check. */
  declared?: boolean
}) {
  return (
    <span
      className="pk-code-value"
      {...identifierAttributes}
      {...declaredFont(declared ? 'code' : undefined)}
      {...(title === undefined ? {} : {title})}
    >
      {children}
    </span>
  )
}
