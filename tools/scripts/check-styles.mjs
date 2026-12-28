// ProjectionStage styles panes, bands, the swipe divider, and connectors inline (`.ph-` classes) and exposes
// `paneEdge` and custom properties (`--pj-pane-band-*`, `--ph-swipe-edge`, `--ph-swipe-fill`, `--ph-pane-chip-*`, …)
// for host theming. Using `!important` in a `.ph-` rule overrides those inline styles and puts the stage's layout
// geometry (gaps and gutters) out of sync with what renders. This script runs Stylelint on host stylesheets with one
// rule, projections/no-important-over-stage: Stylelint's declaration-no-important scoped to `.ph-` selectors.
import {execFileSync} from 'node:child_process'
import {relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import stylelint from 'stylelint'

export const ruleName = 'projections/no-important-over-stage'

export const messages = stylelint.utils.ruleMessages(ruleName, {
  rejected: (property, selector) => `Unexpected !important on ${property} in ${selector}; use paneEdge or stage custom properties instead`,
})

/** The selectors of `node` and every rule it is nested in, innermost first. */
function selectors(node) {
  const found = []
  for (let parent = node.parent; parent; parent = parent.parent) if (parent.type === 'rule') found.push(parent.selector)
  return found
}

const rule = enabled => (root, result) => {
  if (!stylelint.utils.validateOptions(result, ruleName, {actual: enabled, possible: [true]}) || !enabled) return
  root.walkDecls(declaration => {
    if (!declaration.important) return
    const stage = selectors(declaration).find(selector => /\.ph-/u.test(selector))
    if (stage === undefined) return
    stylelint.utils.report({
      ruleName,
      result,
      node: declaration,
      word: declaration.raws.important ?? '!important',
      message: messages.rejected(declaration.prop, stage),
    })
  })
}
rule.ruleName = ruleName
rule.messages = messages

/** The Stylelint configuration: only the stage rule. */
export const config = {plugins: [stylelint.createPlugin(ruleName, rule)], rules: {[ruleName]: true}}

/** The hosts' stylesheets. */
export const files = ['packages/host/*/src/**/*.css']

/**
 * The Stylelint configuration for this repository's own stylesheets: CSS logical properties
 * (.decisions/0094-css-logical-properties.md). Sides, insets, corners, alignment and viewport units are flow-relative
 * (`margin-inline-start`, `inset-block-start`, `text-align: start`, `vb`); box sizes may stay `width` and `height`.
 * `overflow-x` and `overflow-y` stay: `overflow-inline` and `overflow-block` need Chromium 135 and Safari 26, newer than
 * the VS Code the extension supports (1.95, Chromium 128). The directionality lets `--fix` map a physical property to
 * its logical one.
 */
export const logicalConfig = {
  languageOptions: {directionality: {block: 'top-to-bottom', inline: 'left-to-right'}},
  rules: {
    'property-layout-mappings': ['flow-relative', {ignoreProperties: ['/^(min-|max-)?(width|height)$/', 'overflow-x', 'overflow-y']}],
    'value-keyword-layout-mappings': 'flow-relative',
    'unit-layout-mappings': 'flow-relative',
  },
}

/** Every stylesheet Git tracks in this repository. */
export function trackedStylesheets(root) {
  return execFileSync('git', ['ls-files', '-z', '--', '*.css'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean)
}

/** Each warning in `results` as `path:line: text`, relative to `root`. */
const problemsIn = (results, root) =>
  results.flatMap(({source, warnings}) => warnings.map(warning => `${relative(root, source)}:${warning.line}: ${warning.text}`))

// Usage: `node tools/scripts/check-styles.mjs [--fix] [glob…]`. Defaults to this repo's stylesheets: the hosts' for the
// stage rule and every tracked one for logical properties (--fix rewrites what it can). Pass cwd-relative globs to lint
// external hosts built on these packages, with the stage rule only.
if (import.meta.main) {
  const fix = process.argv.includes('--fix')
  const globs = process.argv.slice(2).filter(argument => argument !== '--fix')
  const root = globs.length ? process.cwd() : fileURLToPath(new URL('../../', import.meta.url))
  const {results} = await stylelint.lint({files: globs.length ? globs : files, config, cwd: root})
  if (!results.length) throw new Error(`No stylesheets match ${(globs.length ? globs : files).join(' ')}`)
  const problems = problemsIn(results, root)
  if (problems.length) throw new Error(`Host stylesheets set !important over the stage:\n${problems.join('\n')}`)
  console.log(`Styles: ${results.length} host stylesheets restyle the stage without !important`)
  if (!globs.length) {
    const logical = await stylelint.lint({files: trackedStylesheets(root), config: logicalConfig, cwd: root, fix})
    const physical = problemsIn(logical.results, root)
    if (physical.length) {
      throw new Error(
        `Stylesheets use physical properties; use CSS logical ones (.decisions/0094-css-logical-properties.md, node tools/scripts/check-styles.mjs --fix):\n${physical.join('\n')}`,
      )
    }
    console.log(`Styles: ${logical.results.length} stylesheets use CSS logical properties`)
  }
}
