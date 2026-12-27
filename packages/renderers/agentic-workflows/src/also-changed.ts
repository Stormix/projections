// What changed that no other row of a workflow card shows, by path: the card's "Also changed" row.
import {codeSpan} from '@githubnext/projections-schemas'
import {formatValue, leafChanges} from '@githubnext/projections-renderer-kit'

import type {Value} from './sections.js'
import {shownFields} from './wording.js'

type Data = Record<string, unknown>

/** A value as inline code, as the kit writes a changed value (`formatValue`): never JSON. */
const code = (value: unknown) => codeSpan(formatValue(value))

/**
 * The data a card shows, by path: a change anywhere else (the concurrency group, gh-aw's settings for the GitHub tool,
 * the safe outputs' allowed domains, a description) is listed under "Also changed", so a workflow is never marked
 * modified with nothing visibly changed.
 */
const shownPaths = [
  'path',
  'name',
  'triggers',
  'activation.roles',
  'activation.rolesDeclared',
  'tools',
  'github.toolsets',
  'github.repos',
  'github.settings.minIntegrity',
  'github.settings.readOnly',
  'github.settings.lockdown',
  'sources',
  'mcpServers',
  'bash',
  'network.allowed',
  'network.blocked',
  'permissions',
  'safeOutputs.handlers',
  'safeOutputs.jobs',
  'safeOutputs.staged',
  'safeOutputs.sources',
  'limits',
  'custom',
  'skills',
  'secrets',
  'engine.id',
  'engine.model',
  'strict',
  'lock.status',
  'deprecated',
  'unrecognized',
]
/**
 * Paths drawn in part: Loads shows an import by its path, whether it was read and its classes (an import that arrives or
 * leaves changes the whole list), and the card's warnings are the findings: each one's kind, message and the facts its
 * sentence is worded from (`warningShows`), which the diff lists for both revisions.
 */
const shownPatterns = [/^imports$/u, /^imports\[\d+\]\.(?:path|found|classes)(?:[.[]|$)/u, /^findings(?:$|\[\d+\]$)/u]
/** A finding's field, by path: `findings[2].compiledWith`. */
const findingField = /^findings\[(\d+)\]\.([^.[]+)$/u

/** Whether the warning this revision draws for a finding shows this field of it (`shownFields`). */
function warningShows(path: string, data: Data): boolean {
  const [, index, field] = findingField.exec(path) ?? []
  if (index === undefined || field === undefined) return false
  const findings = Array.isArray(data.findings) ? data.findings : []
  return shownFields(findings[Number(index)]).has(field)
}

const shown = (path: string, data: Data) =>
  shownPaths.some(prefix => path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`)) ||
  shownPatterns.some(pattern => pattern.test(path)) ||
  warningShows(path, data)

/** Paths whose value is prose a person wrote, drawn as a passage in the body font, never as code. */
const prosePaths = new Set(['description'])

/** Whatever else changed between this revision's data and the other's, each path with its value here. */
export function otherChanges(data: Data, theirs?: Data): Value[] {
  if (!theirs) return []
  return leafChanges(theirs, data, '')
    .filter(change => !shown(change.key, data) && change.after !== undefined)
    .map((change): Value => {
      const key = `other:${change.key}`
      if (prosePaths.has(change.key) && typeof change.after === 'string') {
        return {key, text: `${codeSpan(change.key)} ${change.after}`, prose: true}
      }
      return {key, text: `${codeSpan(change.key)} ${code(change.after)}`, name: change.key, value: formatValue(change.after)}
    })
}
