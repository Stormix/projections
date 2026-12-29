// Text in a language a message knows (`MessageWord`): an argument said in its language's direction.

/**
 * Text in a language a message knows, such as another of the catalog's messages (a fold's label in `Show {$label}`):
 * an argument said in its language's direction, so it isn't isolated in a message of the same direction, where text of
 * unknown direction (a label, a path) is. Make one with `messageWord`.
 */
export class MessageWord extends String {
  /** The BCP 47 locale the text is in. */
  readonly locale: string

  constructor(text: string, locale: string) {
    super(text)
    this.locale = locale
  }
}

/** `text`, in `locale`, as an argument a message says in that language's direction (`MessageWord`). */
export function messageWord(text: string, locale: string): MessageWord {
  return new MessageWord(text, locale)
}
