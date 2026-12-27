import {codeSpan, escapeProse, type Entity} from '@githubnext/projections-schemas'
import {compareIds, formatValue, type IconName} from '@githubnext/projections-renderer-kit'
import {otherChanges} from './also-changed.js'

/**
 * What a workflow card shows, section by section, as entries of text with inline code (kit `Prose` draws them). An
 * entry is identified by its `key`, so a comparison can say which arrived, which left and which changed in place.
 */
export interface Value {
  key: string
  /** Text with inline code. */
  text: string
  /**
   * What the entry is (a data path, `lock.compiler`) when its text is that name and then its `value`, so one that changes
   * in place reads as its name once and its value old → new, never the whole entry struck and written again.
   */
  name?: string
  /** The entry's value, as plain text, after its `name`. */
  value?: string
  /** Prose a person wrote (a description), drawn as a passage, so a reworded one reads as a word diff (`ProseDiff`). */
  prose?: true
}

export type SectionId =
  | 'triggers'
  | 'tools'
  | 'repos'
  | 'bash'
  | 'network'
  | 'permissions'
  | 'outputs'
  | 'budgets'
  | 'custom'
  | 'loads'
  | 'secrets'
  | 'other'

export interface SectionSpec {
  id: SectionId
  title: string
  icon: IconName
  /** What the section says when it has no entries. */
  empty: string
  /** The section's entries for one revision; `other` is the other revision's data, when there is one. */
  read: (data: Data, other?: Data) => Value[]
}

type Data = Record<string, unknown>

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const record = (value: unknown): Data => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Data) : {})
function text(value: unknown): string {
  return value === undefined || value === null ? '' : formatValue(value)
}
const code = (value: unknown) => codeSpan(text(value))
/** A list's items as text; a single value is a list of one, as gh-aw reads a scalar `workflows` or `allowed`. */
function strings(value: unknown): string[] {
  if (value === undefined || value === null) return []
  return (Array.isArray(value) ? value : [value]).map(text)
}

/** Where an item came from when an import added it: ` via `shared/otlp.md``. */
function via(data: Data, key: string): string {
  const sources = strings(record(data.sources)[key])
  return sources.length ? ` via ${sources.map(code).join(', ')}` : ''
}

function triggers(data: Data): Value[] {
  const events = list(data.triggers).map(record)
  const activation = record(data.activation)
  return [
    ...events.map(trigger => {
      const detail = text(trigger.detail)
      return {key: `event:${text(trigger.event)}`, text: code(trigger.event) + (detail ? ` ${escapeProse(detail)}` : '')}
    }),
    // gh-aw's default roles go without saying; declared ones are a choice to review.
    ...(activation.rolesDeclared === true ? strings(activation.roles) : []).map(role => ({
      key: `role:${role}`,
      text: `role ${codeSpan(role)}`,
    })),
  ]
}

function tools(data: Data): Value[] {
  const github = record(data.github)
  const settings = record(github.settings)
  const guards: Value[] = []
  if (settings.minIntegrity !== undefined) {
    guards.push({key: 'guard:min-integrity', text: `min-integrity ${code(settings.minIntegrity)}`})
  }
  if (settings.readOnly === true) guards.push({key: 'guard:read-only', text: 'read-only'})
  if (settings.lockdown === true) guards.push({key: 'guard:lockdown', text: 'lockdown'})
  return [
    ...strings(data.tools).map(tool => ({key: `tool:${tool}`, text: code(tool) + via(data, `tools:${tool}`)})),
    ...strings(github.toolsets).map(toolset => ({
      key: `toolset:${toolset}`,
      text: `toolset ${codeSpan(toolset)}${via(data, `toolsets:${toolset}`)}`,
    })),
    ...strings(data.mcpServers).map(server => ({
      key: `mcp:${server}`,
      text: `MCP server ${codeSpan(server)}${via(data, `mcp:${server}`)}`,
    })),
    ...guards,
  ]
}

function repos(data: Data): Value[] {
  if (!strings(data.tools).includes('github')) return []
  const allowed = record(data.github).repos
  if (!Array.isArray(allowed)) return [{key: 'repos:any', text: 'any repository its token reaches'}]
  return strings(allowed).map(repo => ({key: `repo:${repo}`, text: code(repo)}))
}

function bash(data: Data): Value[] {
  if (!Array.isArray(data.bash)) return []
  return strings(data.bash).map(command => ({key: `bash:${command}`, text: command === '*' ? 'any command' : code(command)}))
}

function network(data: Data): Value[] {
  const settings = record(data.network)
  return [
    ...strings(settings.allowed).map(domain => ({key: `allow:${domain}`, text: code(domain) + via(data, `network:${domain}`)})),
    ...strings(settings.blocked).map(domain => ({key: `block:${domain}`, text: `blocks ${codeSpan(domain)}`})),
  ]
}

function permissions(data: Data): Value[] {
  const declared = data.permissions
  // `permissions: {}` grants nothing, unlike inheriting GitHub's defaults (no `permissions`).
  if (typeof declared === 'object' && declared !== null && !Array.isArray(declared) && !Object.keys(declared).length) {
    return [{key: 'permissions:none', text: 'none (`permissions: {}`)'}]
  }
  return Object.entries(record(declared))
    .toSorted(([a], [b]) => compareIds(a, b))
    .map(([scope, level]) => ({key: `permission:${scope}`, text: codeSpan(`${scope}: ${text(level)}`)}))
}

/** A setting's values as inline code: a list's items, or the one value. */
const values = (value: unknown) => (Array.isArray(value) ? value : [value]).map(code).join(', ')
const on = (value: unknown, words: string, setting: string) => (value === true ? words : `${setting} ${code(value)}`)

/**
 * The words for a safe output handler's settings beyond `max`, its target and allowed repositories, `allowed` and
 * `workflows`, in the order the extractor lists them (`blocked: ['pilot:*']` reads ``never `pilot:*` ``). A setting
 * without words of its own reads as its name and value, so no setting the extraction records goes unseen.
 */
const settingWords: Record<string, (value: unknown) => string> = {
  maxLabels: value => `at most ${code(value)} labels`,
  maxPatchSize: value => `patches up to ${code(value)} KB`,
  maxPatchFiles: value => `at most ${code(value)} files a patch`,
  maxSize: value => `up to ${code(value)} KB`,
  maxUploads: value => `at most ${code(value)} uploads`,
  maxLinks: value => `at most ${code(value)} links`,
  target: value => `on ${code(value)}`,
  targetRef: value => `at ${code(value)}`,
  headRepo: value => `from ${code(value)}`,
  baseBranch: value => `onto ${code(value)}`,
  allowedPullRequestRepos: value => `pull requests also to ${values(value)}`,
  autoMerge: value => on(value, 'auto-merges', 'auto-merge'),
  blocked: value => `never ${values(value)}`,
  allowedLabels: value => `labels only ${values(value)}`,
  allowedAdd: value => `adds only ${values(value)}`,
  allowedRemove: value => `removes only ${values(value)}`,
  allowedTransitions: value => `transitions only ${values(value)}`,
  allowedFiles: value => `files only ${values(value)}`,
  excludedFiles: value => `never files ${values(value)}`,
  protectedFiles: value => `protected files ${values(value)}`,
  allowWorkflows: value => on(value, 'may change workflows', 'allow-workflows'),
  allowedBranches: value => `branches only ${values(value)}`,
  allowedBaseBranches: value => `base branches only ${values(value)}`,
  allowedRefs: value => `refs only ${values(value)}`,
  allowedEvents: value => `reviews only ${values(value)}`,
  allowedReviewers: value => `reviewers only ${values(value)}`,
  allowedTeamReviewers: value => `team reviewers only ${values(value)}`,
  allowedFields: value => `fields only ${values(value)}`,
  allowedReasons: value => `reasons only ${values(value)}`,
  allowedWorkflows: value => `workflows only ${values(value)}`,
  allowedPullRequests: value => `pull requests only ${values(value)}`,
  allowedExts: value => `extensions only ${values(value)}`,
  allowedPaths: value => `paths only ${values(value)}`,
  requiredLabels: value => `only on items labeled ${values(value)}`,
  requiredTitlePrefix: value => `only on items titled ${code(value)}…`,
  requiredChecks: value => `after checks ${values(value)}`,
  requiredApprovers: value => `after approval by ${values(value)}`,
  createIfMissing: value => on(value, 'creates missing labels', 'create-if-missing'),
}
/** Handler fields read on their own (`handlerLimits`), or that are no setting. */
const handlerFields = new Set(['kind', 'max', 'maxDeclared', 'targetRepo', 'allowedRepos', 'allowed', 'workflows', 'draft', 'staged'])

/** A safe output handler's limits in words: `max 3`, `to `o/r``, `never `pilot:*``, `staged`. */
function handlerLimits(handler: Data): string {
  const parts: string[] = []
  if (handler.max !== undefined) parts.push(`max ${code(handler.max)}${handler.maxDeclared === false ? ' (default)' : ''}`)
  if (handler.targetRepo !== undefined) parts.push(`to ${code(handler.targetRepo)}`)
  if (strings(handler.allowedRepos).length) parts.push(`also to ${strings(handler.allowedRepos).map(codeSpan).join(', ')}`)
  if (strings(handler.allowed).length) parts.push(`only ${strings(handler.allowed).map(codeSpan).join(', ')}`)
  if (strings(handler.workflows).length) parts.push(`starts ${strings(handler.workflows).map(codeSpan).join(', ')}`)
  // Settings with words in their order, then any other the extraction records, by name.
  const keys = [
    ...Object.keys(settingWords).filter(key => key in handler),
    ...Object.keys(handler)
      .filter(key => !(key in settingWords) && !handlerFields.has(key))
      .toSorted(),
  ]
  for (const key of keys) {
    const value = handler[key]
    if (value === undefined || value === null) continue
    parts.push(settingWords[key]?.(value) ?? `${codeSpan(key)} ${values(value)}`)
  }
  if (handler.draft === true) parts.push('as drafts')
  if (handler.staged === true) parts.push('staged')
  return parts.join(', ')
}

function outputs(data: Data): Value[] {
  const safeOutputs = record(data.safeOutputs)
  const handlers = list(safeOutputs.handlers).map(record)
  return [
    ...handlers.map(handler => {
      const kind = text(handler.kind)
      const words = handlerLimits(handler)
      return {key: `output:${kind}`, text: codeSpan(kind) + (words ? ` ${words}` : '') + importedOutput(safeOutputs, kind)}
    }),
    ...strings(safeOutputs.jobs).map(job => ({key: `job:${job}`, text: `job ${codeSpan(job)}`})),
    ...(safeOutputs.staged === true ? [{key: 'staged', text: 'every output staged'}] : []),
  ]
}

function importedOutput(safeOutputs: Data, kind: string) {
  const sources = strings(record(safeOutputs.sources)[kind])
  return sources.length ? ` via ${sources.map(codeSpan).join(', ')}` : ''
}

/**
 * Budgets in the order a reviewer weighs them, each `{value, declared}`. One left at gh-aw's default isn't listed,
 * unless the other revision declares it: then its default is the counterpart a change moves from or to.
 */
const budgetNames: readonly [string, string, string][] = [
  ['timeoutMinutes', 'timeout', ' min'],
  ['maxTurns', 'turns', ''],
  ['maxToolCalls', 'tool calls', ''],
  ['maxAiCredits', 'AI credits per run', ''],
  ['maxDailyAiCredits', 'AI credits per day', ''],
]

function budgets(data: Data, other?: Data): Value[] {
  const limits = record(data.limits)
  const theirs = record(other?.limits)
  return budgetNames.flatMap(([key, name, unit]) => {
    const limit = record(limits[key])
    const declared = limit.declared !== false
    if (!(key in limits) || (!declared && record(theirs[key]).declared !== true)) return []
    const value = limit.value
    const shown = typeof value === 'number' ? `${value.toLocaleString('en')}${unit}` : text(value)
    return [{key: `budget:${key}`, text: `${name} ${codeSpan(shown)}${declared ? '' : ' (default)'}`}]
  })
}

/** Imports and skills, each with its classes (`guardrail`), by name so a moved pin changes in place. */
function loads(data: Data): Value[] {
  const classes = (entry: Data) => {
    const names = strings(entry.classes)
    return names.length ? ` · ${names.map(codeSpan).join(', ')}` : ''
  }
  return [
    ...list(data.skills)
      .map(record)
      .map(skill => ({key: `skill:${text(skill.name ?? skill.ref)}`, text: `skill ${code(skill.ref)}${classes(skill)}`})),
    ...list(data.imports)
      .map(record)
      .map(entry => ({
        key: `import:${text(entry.path)}`,
        text: `${code(entry.path)}${entry.found === false ? ' (not read)' : ''}${classes(entry)}`,
      })),
  ]
}

/** gh-aw's custom step lists, by the name the extraction gives each. */
const stepFields: readonly [string, string][] = [
  ['steps', 'steps'],
  ['preSteps', 'pre-steps'],
  ['preAgentSteps', 'pre-agent-steps'],
  ['postSteps', 'post-steps'],
]

/** Custom jobs, and how many custom steps run where: a step added before the agent is one more `pre-agent-steps`. */
function custom(data: Data): Value[] {
  const declared = record(data.custom)
  const steps = record(declared.steps)
  return [
    ...strings(declared.jobs).map(job => ({key: `custom-job:${job}`, text: `job ${codeSpan(job)}`})),
    ...stepFields.flatMap(([name, field]) => {
      const count = steps[name]
      return typeof count === 'number'
        ? [{key: `steps:${name}`, text: `${codeSpan(field)}: ${count} ${count === 1 ? 'step' : 'steps'}`}]
        : []
    }),
  ]
}

function secrets(data: Data): Value[] {
  return strings(data.secrets).map(secret => ({key: `secret:${secret}`, text: codeSpan(secret)}))
}

/** The card's sections, in the order a reviewer reads a workflow: what starts it, what it reaches, what it writes, what it may spend, what it loads. */
export const sectionSpecs: readonly SectionSpec[] = [
  {id: 'triggers', title: 'Starts on', icon: 'event', empty: 'nothing', read: triggers},
  {id: 'tools', title: 'Tools', icon: 'plugin', empty: 'none', read: tools},
  {id: 'repos', title: 'Repositories', icon: 'host', empty: 'no GitHub tool', read: repos},
  {id: 'bash', title: 'Bash', icon: 'command', empty: 'off', read: bash},
  {id: 'network', title: 'Network', icon: 'network', empty: 'none', read: network},
  {id: 'permissions', title: 'Permissions', icon: 'policy', empty: 'GitHub’s defaults', read: permissions},
  {id: 'outputs', title: 'Writes', icon: 'file', empty: 'nothing', read: outputs},
  {id: 'budgets', title: 'Budgets', icon: 'agent', empty: 'gh-aw’s defaults', read: budgets},
  {id: 'custom', title: 'Custom steps', icon: 'job', empty: 'none', read: custom},
  {id: 'loads', title: 'Loads', icon: 'module', empty: 'nothing', read: loads},
  {id: 'secrets', title: 'Secrets', icon: 'credential', empty: 'none', read: secrets},
  {id: 'other', title: 'Also changed', icon: 'changed', empty: 'nothing', read: otherChanges},
]

/** The entity's `data`, or none. */
export const dataOf = (entity: Entity | undefined): Data => record(entity?.data)
