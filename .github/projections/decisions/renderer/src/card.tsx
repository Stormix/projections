import type {ReactNode} from 'react'
import {
  fieldLine,
  fieldLines,
  leafChanges,
  type ChangeClassification,
  type ComparisonModel,
  type FieldLine,
} from '@githubnext/projections-sdk/kit'
import {ownViewChange} from '@githubnext/projections-sdk/renderer'
import {
  EntityCard,
  Fact,
  Facts,
  Identifier,
  ProseDiff,
  ValueChange,
  ValueList,
  useHeldPane,
  type ValueItem,
} from '@githubnext/projections-sdk/kit/react'
import {CODE_KEYWORD, DRAWN_FIELDS, KIND_WORDS, LABELS, LINK_EXISTS, NO_DECISION, STATUS_WORDS, YES_NO} from './constants.js'
import {alternativeText, linkFragment, linkedFile, recordOf, type Alternative, type DecisionRecord} from './data.js'
import {members, reordered} from './members.js'
import {Paths, type GovernedPath} from './paths.js'
import {recordStatus} from './status.js'

type Row = ComparisonModel['entities'][number]

export interface CardProps {
  row: Row
  /** Diff mode: the record's change, marked on its card. */
  mark?: ChangeClassification | undefined
  /** Diff mode and held panes: changed values show as changes (old and new). */
  changes: boolean
  /** Every record's title by ID, for the records this one supersedes, is superseded by and links to. */
  titles: ReadonlyMap<string, string>
  /** Every record's ID by its file, for a link that names a record by its file. */
  files: ReadonlyMap<string, string>
  /** The paths this record governs, by glob. */
  paths: (glob: string) => GovernedPath
  emphasis: (row: Row) => number
  selectedId: string | null
  onSelect: (id: string) => void
}

const word = (words: Record<string, string>, value: string) => words[value] ?? value

/**
 * The changed `data` fields a card doesn't draw in its own words, one line each. A structured field is a line per
 * value that changed in it, old and new (`field[0].name`), never a summary with neither.
 */
function otherLines(row: Row): FieldLine[] {
  return fieldLines(row)
    .filter(line => !DRAWN_FIELDS.has(line.key))
    .flatMap(line => {
      if (!line.summary) return [line]
      return leafChanges(row.before?.data?.[line.key], row.after?.data?.[line.key], line.key).map(change =>
        fieldLine(change.key, change.before, change.after),
      )
    })
}

/** Whether a record's `links` entry names something the revision has, or undefined when it names no repository path. */
const linkExists = (record: DecisionRecord, link: string) => record.localLinks.find(entry => entry.link === link)?.exists

/** A keyword as words, or as code where it is code. */
const keyword = (value: string): ReactNode => (CODE_KEYWORD.test(value) ? <Identifier>{value}</Identifier> : value)

/**
 * One decision record as a card: its kind and ID over its title, its status and date in a line under it, its Decision
 * text as prose, then the rest of its front matter as facts, each label above its value: the records it supersedes, is
 * superseded by and links to (each with its title), the paths it governs, its keywords and file, then its rejected
 * alternatives, each with its reason. In a comparison a changed value shows its old and new value, a list the members
 * it gained and lost, and the Decision a word diff; its footer names a status change in the records' own words
 * (`recordStatus`).
 */
export function DecisionCard(props: CardProps) {
  const {row, changes, titles, files} = props
  const pane = useHeldPane()
  const was = row.before ? recordOf(row.before) : undefined
  const now = row.after ? recordOf(row.after) : undefined
  const shown = now ?? was
  if (!shown) return null
  const comparing = changes && was !== undefined && now !== undefined
  const scalar = (key: 'status' | 'date' | 'file', words?: Record<string, string>, font?: 'code'): ReactNode => {
    const read = (value: string | undefined) => {
      if (!value) return undefined
      if (words) return word(words, value)
      return value
    }
    if (comparing && was[key] !== now[key]) return <ValueChange variant="text" before={read(was[key])} after={read(now[key])} font={font} />
    return read(shown[key])
  }
  const reference = (id: string): ReactNode => {
    const title = titles.get(id)
    return (
      <>
        <Identifier>{id}</Identifier>
        {title && ` ${title}`}
      </>
    )
  }
  // Where a link kept in both revisions gained or lost what it names (a deleted document): under it, old and new.
  const existence = (value: string): ReactNode => {
    if (!comparing) return null
    const [before, after] = [linkExists(was, value), linkExists(now, value)]
    if (before === undefined || after === undefined || before === after) return null
    return (
      <span className="dc-path-change">
        <span className="dc-path-fact">
          <span className="dc-path-label">{LINK_EXISTS}</span>
          <ValueChange variant="text" before={YES_NO[String(before)]} after={YES_NO[String(after)]} />
        </span>
      </span>
    )
  }
  const linkTarget = (value: string): ReactNode => {
    const id = titles.has(value) ? value : files.get(linkedFile(value))
    if (id === undefined || !titles.has(id)) return <Identifier>{value}</Identifier>
    const fragment = linkFragment(value)
    return (
      <>
        {reference(id)}
        {fragment && (
          <>
            {' '}
            <Identifier>{fragment}</Identifier>
          </>
        )}
      </>
    )
  } // A link names a record by its ID or its file: either shows the record with its title, and the part of it the link
  // points to (`#why`), so two links to one record in different places read apart.
  const link = (value: string): ReactNode => (
    <>
      {linkTarget(value)}
      {existence(value)}
    </>
  )

  const list = (
    key: 'supersedes' | 'supersededBy' | 'links' | 'keywords',
    label: string,
    render: (value: string) => ReactNode,
    options: {layout: 'inline' | 'stack'; font?: 'code'},
  ) => {
    const items = members(was?.[key], now?.[key], value => value, comparing, pane)
    if (!items.length) return null
    if (reordered(items, was?.[key], now?.[key], comparing, pane)) {
      return (
        <Fact label={label}>
          <ValueChange variant="text" before={was?.[key]} after={now?.[key]} font={options.font} />
        </Fact>
      )
    }
    const values: ValueItem[] = items.map(item => ({key: item.key, label: render(item.value), change: item.change}))
    return (
      <Fact label={label}>
        <ValueList label={label} items={values} layout={options.layout} font={options.font} sign={false} />
      </Fact>
    )
  }
  const alternatives = members<Alternative>(was?.alternatives, now?.alternatives, item => item.alternative, comparing, pane)
  const others = comparing ? otherLines(row) : []
  const kindWord = word(KIND_WORDS, shown.kind)
  const kind =
    comparing && was.kind !== now.kind ? <ValueChange variant="text" before={word(KIND_WORDS, was.kind)} after={kindWord} /> : kindWord
  const title = comparing && was.title !== now.title ? <ValueChange variant="text" before={was.title} after={now.title} /> : shown.title
  // A changed path another card presents is shown here too, its change on its row: the card presents it as well. Its
  // paths are the ones it lists (`Paths`), so a held pane's card stands for only its own revision's.
  const aliases = changes
    ? members(was?.paths, now?.paths, value => value, comparing, pane).flatMap(({value: glob}) => {
        const path = props.paths(glob)
        return path.row && !path.presents && path.row.status !== 'unchanged' ? [path.row.id] : []
      })
    : []
  const status = scalar('status', STATUS_WORDS)
  const date = shown.date || was?.date ? scalar('date') : undefined
  // Its short facts as one muted line under its title; a changed one still shows its old and new value.
  const meta = (
    <>
      {status}
      {date !== undefined && <> · {date}</>}
    </>
  )
  return (
    <EntityCard
      id={row.id}
      subtitle={meta}
      aliases={aliases.length ? aliases : undefined}
      kind={kind}
      aside={<Identifier>{shown.id}</Identifier>}
      label={title}
      selected={props.selectedId === row.id}
      onSelect={props.onSelect}
      change={row}
      status={recordStatus(row)}
      emphasis={props.emphasis(row)}
      mark={props.mark}
    >
      {/* Carried by its card across a change of scope: the page's glide measures the cards, not every line of text. */}
      <div className="dc-body" {...ownViewChange}>
        <p className="dc-decision">
          {shown.decision || was?.decision ? (
            <ProseDiff before={comparing ? was.decision : undefined} after={shown.decision} />
          ) : (
            <span className="dc-quiet">{NO_DECISION}</span>
          )}
        </p>
        <Facts>
          {list('supersedes', LABELS.supersedes, reference, {layout: 'stack'})}
          {list('supersededBy', LABELS.supersededBy, reference, {layout: 'stack'})}
          {list('links', LABELS.links, link, {layout: 'stack'})}
          <Paths {...props} was={was} now={now} comparing={comparing} pane={pane} />
          {list('keywords', LABELS.keywords, keyword, {layout: 'inline'})}
          <Fact label={LABELS.file} font="code">
            {scalar('file', undefined, 'code')}
          </Fact>
          {others.map(line => (
            <Fact key={line.key} label={line.key}>
              <ValueChange variant="text" before={line.before} after={line.after} members={line.members} font="code" />
            </Fact>
          ))}
        </Facts>
        {alternatives.length > 0 && (
          <section className="dc-alternatives" aria-label={LABELS.alternatives}>
            <h4 className="dc-heading">{LABELS.alternatives}</h4>
            {reordered(alternatives, was?.alternatives, now?.alternatives, comparing, pane) ? (
              <ValueChange variant="text" before={was?.alternatives.map(alternativeText)} after={now?.alternatives.map(alternativeText)} />
            ) : (
              <ValueList
                label={LABELS.alternatives}
                layout="lines"
                sign={false}
                items={alternatives.map(item => ({
                  key: item.key,
                  label: alternativeText(item.value),
                  change: item.change,
                  ...(item.was ? {was: alternativeText(item.was)} : {}),
                }))}
              />
            )}
          </section>
        )}
      </div>
    </EntityCard>
  )
}
