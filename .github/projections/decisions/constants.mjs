// The decisions projection's fixed values: where the records live, how they are named and what a record holds, as
// .decisions/README.md describes them.

/** The records' directory, relative to the repository's root. */
export const RECORDS_DIRECTORY = '.decisions'

/** Files in the records' directory that aren't records. */
export const NOT_RECORDS = ['README.md']

/** Digits in a record's ID, which its file name starts with (`0027-no-merge-queue.md`). */
export const ID_DIGITS = 4

/** The kinds a record declares, each its entity's kind. */
export const RECORD_KINDS = ['decision', 'invariant', 'principle']

/** The entity kind of a record whose `kind` is missing or not one of `RECORD_KINDS`, so the rules can still see it. */
export const UNKNOWN_RECORD_KIND = 'record'

/** The prefix of the ID of a record that can have neither the ID it declares nor its file's name: then its path. */
export const FILE_ID_PREFIX = 'file:'

/** The entity kind of a path a record governs, and the prefix of its ID. */
export const PATH_KIND = 'path'
export const PATH_ID_PREFIX = 'path:'

/** The relationship kinds. */
export const SUPERSEDES = 'supersedes'
export const LINKS_TO = 'links-to'
export const GOVERNS = 'governs'

/** The front matter fields that hold lists, as the records write them, and the `data` field each becomes. */
export const LIST_FIELDS = {
  supersedes: 'supersedes',
  superseded_by: 'supersededBy',
  keywords: 'keywords',
  paths: 'paths',
  links: 'links',
}

/** The heading of the optional section that lists rejected alternatives, each `<alternative>: <reason>`. */
export const REJECTED_ALTERNATIVES = 'Rejected alternatives'

/** The heading of the section whose first paragraph is the record's statement. */
export const DECISION_SECTION = 'Decision'

/** The heading level of a record's sections (`## Decision`). */
export const SECTION_LEVEL = 2

/** The extraction's domain schema. */
export const SCHEMA = 'graph/v0'
