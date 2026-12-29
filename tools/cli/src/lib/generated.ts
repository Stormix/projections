// The registry of committed generated files: what writes each, from which inputs, and how to check it is current.
// Every file whose first line is a comment saying it was generated must be covered by an entry; `tools generated`
// reports any that aren't, and this package's tests fail on them.
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {git, matches, walk, type Command} from './repo.ts'
import {markerProbeLength} from '../constants.ts'

/** What a generator needs before it can run. */
export type Need = 'build' | 'cli' | 'nightly' | 'rust' | 'dist' | 'network' | 'browser' | 'toolchains'

export type Check =
  | {mode: 'script'; commands: Command[]}
  | {mode: 'snapshot'}
  | {mode: 'tests'; commands: Command[]}
  | {mode: 'none'; reason: string}

export interface Generator {
  name: string
  description: string
  /** Globs of the committed files it writes. */
  outputs: string[]
  /** Globs of the sources it reads: a change to one may need regenerating. */
  inputs: string[]
  generate: Command[]
  check: Check
  needs: Need[]
  /** Whether `tools fix` runs it (offline and deterministic) when its needs are met. */
  fix: boolean
}

const npm = (...argv: string[]): Command => ({argv: ['npm', ...argv]})
const node = (...argv: string[]): Command => ({argv: ['node', ...argv]})

/** A Rust test that writes its committed file with the variable `update` set to `1`, and checks it without. */
const cargoTest = (crate: string, test: string, update: string): Pick<Generator, 'generate' | 'check' | 'needs' | 'fix'> => {
  const argv = ['cargo', 'test', '--locked', '-p', crate, '--test', test]
  return {generate: [{argv, env: {[update]: '1'}}], check: {mode: 'script', commands: [{argv}]}, needs: ['rust'], fix: true}
}

export const generators: Generator[] = [
  {
    name: 'reference-docs',
    description: 'docs/reference pages and docs/agents prompt files, from action.yml, the schemas, tokens, renderers, catalog and SDK APIs',
    outputs: ['docs/reference/**/*.md', 'docs/agents/*.md'],
    inputs: [
      'action.yml',
      'packages/schemas/src/**',
      'packages/renderers/sdk/src/**',
      'packages/renderers/kit/src/**',
      'packages/renderers/*/package.json',
      'packages/cli/src/**',
      'packages/cli/templates/SKILL.md',
      'packages/extractors/catalog/**',
      'packages/extractors/sdk/src/**',
      'packages/extractors/sdk-go/extractor/**',
      // The Elixir and Ruby SDKs' sources.
      'packages/extractors/sdk-*/lib/**',
      'packages/cli/python/projections/**',
      'packages/extractors/sdk-php/src/**',
      'docs/setup/**',
      'tools/scripts/reference-docs.mjs',
      'tools/scripts/reference-docs/**',
    ],
    generate: [npm('run', 'docs:generate')],
    check: {mode: 'script', commands: [npm('run', 'docs:check')]},
    needs: ['build', 'nightly'],
    fix: true,
  },
  {
    name: 'builtin-docs',
    description:
      "The generated regions of the built-ins' pages (docs/builtins): facts, inputs, options and definitions from the catalog, manifests and schemas; the rest is written by hand",
    outputs: ['docs/builtins/**/*.md'],
    inputs: [
      'packages/cli/src/**',
      'packages/extractors/catalog/**',
      'packages/extractors/*/src/**',
      'packages/renderers/*/package.json',
      'packages/schemas/src/**',
      'tools/scripts/reference-docs.mjs',
      'tools/scripts/reference-docs/**',
      '.oxfmtrc.json',
    ],
    generate: [npm('run', 'docs:generate', '--', '--only', 'builtins')],
    check: {mode: 'script', commands: [node('tools/scripts/reference-docs.mjs', '--check', '--only', 'builtins')]},
    needs: ['build'],
    fix: true,
  },
  {
    name: 'schemas',
    description:
      "The published JSON Schemas, the internal schemas (the runner API's and the repository files'), the engine data rules fixture, the extractor SDK contract, the CI artifact contract and the Action's built-in comparator IDs, from the TypeBox sources, src/sdk.ts, src/artifact.ts and src/constants.ts",
    outputs: [
      'packages/schemas/schemas/**/*.json',
      'packages/schemas/internal/*.json',
      'packages/schemas/fixtures/data-rules.json',
      'packages/schemas/fixtures/artifact-contract.json',
      'packages/schemas/fixtures/sdk/contract.json',
      'packages/integrations/github-action/src/artifact-contract.generated.mjs',
      'packages/integrations/github-action/src/builtin-comparators.generated.mjs',
    ],
    inputs: ['packages/schemas/src/**', 'packages/schemas/scripts/generate.mjs'],
    generate: [npm('run', 'generate', '--workspace', '@githubnext/projections-schemas')],
    check: {
      mode: 'script',
      commands: [
        npm('run', 'build', '--workspace', '@githubnext/projections-schemas'),
        node('packages/schemas/scripts/generate.mjs', '--check'),
      ],
    },
    needs: [],
    fix: true,
  },
  {
    name: 'vscode-tools',
    description: "packages/integrations/vscode/package.json's languageModelTools, from the CLI's agent tool catalog",
    outputs: ['packages/integrations/vscode/package.json'],
    inputs: ['packages/cli/src/**', 'packages/integrations/vscode/scripts/tools.mjs'],
    generate: [node('packages/integrations/vscode/scripts/tools.mjs')],
    check: {mode: 'script', commands: [node('packages/integrations/vscode/scripts/tools.mjs', '--check')]},
    needs: ['cli'],
    fix: true,
  },
  {
    name: 'sdkgen',
    description:
      "What every extractor SDK shares, from one source: the SDK contract's constants, shared messages and token weight tables, the protocol's and domain schemas' types in each SDK, and the concept table in the extractor contract",
    outputs: [
      'packages/sdk/src/extractor/constants/contract.generated.ts',
      'packages/sdk/src/extractor/constants/token-weights.generated.ts',
      'packages/cli/python/projections/_contract.py',
      'packages/cli/python/projections/_token_weights.py',
      'packages/extractors/sdk-go/extractor/contract.go',
      'packages/extractors/sdk-go/extractor/pipeline/contract.go',
      'packages/extractors/sdk-go/extractor/token_weights.go',
      'packages/extractors/sdk/src/contract.rs',
      'packages/extractors/sdk-go/extractor/protocol.go',
      'packages/extractors/sdk/src/schema.rs',
      'packages/cli/python/projections/schema.py',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/Contract/Contract.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/Contract/Messages.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/Contract/TokenWeights.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/Schema/Protocol.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/Schema/Domains/Api.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/Schema/Domains/Database.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts/FactsDocument.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts/SharedFacts.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts/DiFacts.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts/EfCoreFacts.cs',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts/ApiFacts.cs',
      'packages/extractors/dotnet-support/helper/FactKinds.cs',
      'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/Contract.java',
      'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/Messages.java',
      'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/TokenWeights.java',
      'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/json/JsonMessages.java',
      'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/schema/*.java',
      'packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/projections/extractor/domains/*.java',
      'packages/extractors/sdk-elixir/lib/projections/contract.ex',
      'packages/extractors/sdk-elixir/lib/projections/messages.ex',
      'packages/extractors/sdk-elixir/lib/projections/token_weights.ex',
      'packages/extractors/sdk-elixir/lib/projections/schema/*.ex',
      'packages/extractors/sdk-elixir/lib/projections/domains/*.ex',
      'packages/extractors/sdk-php/src/Contract.php',
      'packages/extractors/sdk-php/src/Messages.php',
      'packages/extractors/sdk-php/src/TokenWeights.php',
      'packages/extractors/sdk-php/src/Schema/*.php',
      'packages/extractors/sdk-php/src/Domains/*.php',
      'packages/extractors/sdk-php/src/Domains/*/*.php',
      'packages/extractors/sdk-ruby/lib/githubnext/projections/contract.rb',
      'packages/extractors/sdk-ruby/lib/githubnext/projections/token_weights.rb',
      'packages/extractors/sdk-ruby/lib/githubnext/projections/schema.rb',
      'packages/extractors/sdk-ruby/lib/githubnext/projections/domains.rb',
      'packages/extractors/sdk-ruby/lib/githubnext/projections/domains/*.rb',
      'docs/contracts/extractors.md',
    ],
    // The contract's and the schemas' sources too: `tools fix --affected` plans once, before the schemas generator
    // rewrites what sdkgen reads.
    inputs: [
      'packages/schemas/src/**',
      'packages/schemas/fixtures/sdk/contract.json',
      'packages/schemas/schemas/**/*.json',
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet/Facts/schemas/*.json',
      'packages/tokens/weights/*.json',
      'tools/sdkgen/**',
    ],
    generate: [node('tools/sdkgen/sdkgen.mjs')],
    check: {mode: 'script', commands: [node('tools/sdkgen/sdkgen.mjs', '--check')]},
    needs: [],
    fix: true,
  },
  {
    name: 'node-extractor-module',
    description:
      'packages/cli/node/extractor.mjs: @githubnext/projections-sdk/extractor bundled into one module, which the CLI gives extractors run with node',
    outputs: ['packages/cli/node/extractor.mjs'],
    // The contract's constants and messages and the token weights reach the bundle through sdkgen, which runs first.
    inputs: [
      'packages/sdk/src/extractor.ts',
      'packages/sdk/src/extractor/**',
      'packages/sdk/scripts/extractor-module.mjs',
      'packages/schemas/src/sdk.ts',
      'packages/schemas/src/constants.ts',
      'packages/schemas/fixtures/sdk/contract.json',
      'packages/tokens/weights/*.json',
      'tools/sdkgen/**',
    ],
    generate: [npm('run', 'generate:extractor', '--workspace', '@githubnext/projections-sdk')],
    check: {mode: 'script', commands: [node('packages/sdk/scripts/extractor-module.mjs', '--check')]},
    needs: [],
    fix: true,
  },
  {
    name: 'product-icons',
    description: "The Projections mark and the parts' icons: brand/parts SVGs, the VS Code icon font and the SDK's default icon tokens",
    outputs: [
      'brand/parts/*.svg',
      'packages/integrations/vscode/media/icons/projections-icons.woff',
      'packages/renderers/sdk/src/part-icons.generated.ts',
    ],
    inputs: ['tools/scripts/product-icons.mjs', 'tools/scripts/icon-font.mjs', 'brand/projections-mark.svg'],
    generate: [npm('run', 'icons')],
    check: {mode: 'script', commands: [npm('run', 'check:icons')]},
    needs: [],
    fix: true,
  },
  {
    name: 'social-preview',
    description: 'The repository social preview, brand/social-preview.png (dark) and brand/social-preview-light.png',
    outputs: ['brand/social-preview.png', 'brand/social-preview-light.png'],
    inputs: ['tools/scripts/social-preview.mjs', 'packages/renderers/sdk/vendor/fonts/projector-sans.woff2'],
    generate: [npm('run', 'social-preview')],
    check: {mode: 'script', commands: [npm('run', 'check:social-preview')]},
    needs: [],
    fix: true,
  },
  {
    name: 'layers',
    description:
      'The kit\'s layers: every z-index its CSS uses (packages/renderers/kit/styles/table-layers.generated.css for a data table, styles/layers.generated.css for the rest) and the lists in the table guide\'s "How table lines layer" and the frames guide\'s "How frames layer", from the kit\'s ordered lists (src/layers.ts)',
    outputs: [
      'packages/renderers/kit/styles/table-layers.generated.css',
      'packages/renderers/kit/styles/layers.generated.css',
      'docs/guides/renderer-kit-tables.md',
      'docs/guides/renderer-kit-frames.md',
    ],
    inputs: ['packages/renderers/kit/src/layers.ts', 'packages/renderers/kit/scripts/layers.mjs', '.oxfmtrc.json'],
    generate: [node('packages/renderers/kit/scripts/layers.mjs')],
    check: {mode: 'script', commands: [node('packages/renderers/kit/scripts/layers.mjs', '--check')]},
    needs: [],
    fix: true,
  },
  {
    name: 'check-groups',
    description:
      "The lists of look and behavior checks in packages/renderers/testing/off-system.md, between its check-groups markers, from the checks' groups (packages/renderers/testing/src/checks/groups.ts); the rest is written by hand",
    outputs: ['packages/renderers/testing/off-system.md'],
    inputs: ['packages/renderers/testing/src/checks/groups.ts', 'packages/renderers/testing/scripts/check-groups.mjs', '.oxfmtrc.json'],
    generate: [node('packages/renderers/testing/scripts/check-groups.mjs')],
    check: {mode: 'script', commands: [node('packages/renderers/testing/scripts/check-groups.mjs', '--check')]},
    needs: [],
    fix: true,
  },
  {
    name: 'codicon-tokens',
    description: 'packages/host/vscode-ui/src/icons.generated.ts: the renderer icon tokens as codicons',
    outputs: ['packages/host/vscode-ui/src/icons.generated.ts'],
    inputs: ['packages/host/vscode-ui/scripts/icons.mjs', 'packages/host/core/src/**/icons*', 'packages/renderers/sdk/src/tokens.ts'],
    generate: [npm('run', 'icons', '--workspace', '@githubnext/projections-host-vscode')],
    check: {mode: 'snapshot'},
    needs: [],
    fix: true,
  },
  {
    name: 'host-vscode-notices',
    description: 'packages/host/vscode-ui/THIRD_PARTY_NOTICES.md, the licences of what the VS Code UI bundles',
    outputs: ['packages/host/vscode-ui/THIRD_PARTY_NOTICES.md'],
    inputs: [
      'packages/host/vscode-ui/package.json',
      'packages/host/vscode-ui/scripts/notices.mjs',
      'packages/host/core/build/ui-notices.mjs',
      'package-lock.json',
    ],
    generate: [node('packages/host/vscode-ui/scripts/notices.mjs')],
    check: {mode: 'script', commands: [node('packages/host/vscode-ui/scripts/notices.mjs', '--check')]},
    needs: [],
    fix: true,
  },
  {
    name: 'crate-notices-table',
    description: "notices/README.md's table of the upstream license texts, from notices/notices.json; the rest is written by hand",
    outputs: ['notices/README.md'],
    inputs: ['notices/notices.json', 'tools/scripts/notices.mjs'],
    generate: [node('tools/scripts/notices.mjs', '--write')],
    check: {mode: 'snapshot'},
    needs: [],
    fix: true,
  },
  {
    name: 'rules-language',
    description: "packages/comparators/rules/language.json, the rules language's manifest (the interpreter's identity)",
    outputs: ['packages/comparators/rules/language.json'],
    inputs: ['packages/comparators/rules/src/**'],
    ...cargoTest('projections-comparator-rules', 'language', 'UPDATE_LANGUAGE'),
  },
  {
    name: 'verification-fixtures',
    description: "packages/schemas/fixtures/verifications.json: verification documents the rules evaluator made, for their readers' tests",
    outputs: ['packages/schemas/fixtures/verifications.json'],
    inputs: ['packages/comparators/rules/src/**', 'packages/comparators/rules/tests/verifications.rs'],
    ...cargoTest('projections-comparator-rules', 'verifications', 'UPDATE_VERIFICATIONS'),
  },
  {
    name: 'python-identifiers',
    description:
      "The Python library's table of an import name's letters and digits (projections_python/api/_identifiers.py), from the pinned Rust toolchain's char::is_alphabetic and char::is_alphanumeric",
    outputs: ['packages/extractors/sdk-python/python/projections_python/api/_identifiers.py'],
    inputs: ['rust-toolchain.toml', 'packages/extractors/python-api/tests/identifiers.rs'],
    ...cargoTest('projections-extractor-python-api', 'identifiers', 'UPDATE_IDENTIFIERS'),
  },
  {
    name: 'elixir-characters',
    description:
      "The Elixir reader's table of character classes and lowercase mapping (sdk-elixir/elixir/lib/projections/elixir/unicode.ex), from the pinned Rust toolchain's char",
    outputs: ['packages/extractors/sdk-elixir/elixir/lib/projections/elixir/unicode.ex'],
    inputs: ['rust-toolchain.toml', 'packages/extractors/elixir-support/tests/characters.rs'],
    ...cargoTest('projections-extractor-elixir-support', 'characters', 'UPDATE_CHARACTERS'),
  },
  {
    name: 'ci-schemas',
    description: "The JSON Schemas of CI's rules file and of the CI planner's table of cases, from their TypeBox sources",
    outputs: ['.github/ci-rules.schema.json', 'tools/cli/test/ci-plan.cases.schema.json'],
    inputs: ['tools/cli/src/lib/ci-rules.schema.ts', 'tools/cli/src/lib/ci-plan-cases.schema.ts', 'tools/scripts/ci-schemas.mjs'],
    generate: [node('tools/scripts/ci-schemas.mjs')],
    check: {mode: 'script', commands: [node('tools/scripts/ci-schemas.mjs', '--check')]},
    needs: [],
    fix: true,
  },
  {
    name: 'decisions-invariants',
    description:
      'The invariants list in .decisions/README.md (its generated region), from the kind: invariant decision records beside it; the rest of the file is written by hand',
    outputs: ['.decisions/README.md'],
    inputs: [
      '.decisions/*.md',
      'tools/cli/src/lib/decision-body.ts',
      'tools/cli/src/lib/decision-format.ts',
      'tools/cli/src/lib/decision-records.ts',
      'tools/cli/src/lib/decisions.ts',
      'tools/scripts/decisions.mjs',
    ],
    generate: [node('tools/scripts/decisions.mjs')],
    check: {mode: 'script', commands: [node('tools/scripts/decisions.mjs', '--check')]},
    needs: [],
    fix: true,
  },
  {
    name: 'ci-table',
    description: "docs/maintainers/ci-plan.md: what CI runs for each case of the CI planner's table, by the rules",
    outputs: ['docs/maintainers/ci-plan.md'],
    // The rules and cases, and what the planner reads the graph from (ci-facts.ts) where workspaces and crates live:
    // manifests, what crates read by path and build scripts build, renderers' scenarios, Playwright configs and mutation
    // testing's globs.
    inputs: [
      '.github/ci-rules.json',
      'tools/cli/test/ci-plan.cases.json',
      'tools/cli/src/lib/*.ts',
      'tools/scripts/ci-table.mjs',
      'tools/scripts/reference-docs/shared.mjs',
      'package.json',
      'Cargo.toml',
      '.cargo/mutants.toml',
      ...['packages', 'examples', 'tools'].flatMap(area => [
        `${area}/**/package.json`,
        `${area}/**/Cargo.toml`,
        `${area}/**/*.rs`,
        `${area}/**/scripts/**`,
        `${area}/**/playwright.config.ts`,
      ]),
      'packages/renderers/*/scenarios.json',
    ],
    generate: [node('tools/scripts/ci-table.mjs')],
    check: {mode: 'script', commands: [node('tools/scripts/ci-table.mjs', '--check')]},
    needs: [],
    fix: true,
  },
  {
    name: 'release-workflow',
    description: '.github/workflows/release.yml, generated by dist from dist-workspace.toml',
    outputs: ['.github/workflows/release.yml'],
    inputs: ['dist-workspace.toml', 'Cargo.toml', '.github/release-build-setup.yml'],
    generate: [node('tools/scripts/dist.mjs')],
    check: {mode: 'script', commands: [node('tools/scripts/dist.mjs', '--check')]},
    needs: ['dist'],
    fix: false,
  },
  {
    name: 'linguist',
    description: "packages/renderers/sdk/vendor/linguist: GitHub Linguist's language table at a pinned release, calibrated to the palette",
    outputs: ['packages/renderers/sdk/vendor/linguist/**'],
    inputs: [
      'packages/renderers/sdk/scripts/linguist.mjs',
      'packages/renderers/sdk/scripts/calibration.mjs',
      'packages/renderers/sdk/scripts/colors.mjs',
    ],
    generate: [node('packages/renderers/sdk/scripts/linguist.mjs')],
    check: {mode: 'none', reason: 'fetches the pinned Linguist release from GitHub'},
    needs: ['build', 'network'],
    fix: false,
  },
  {
    name: 'fonts',
    description:
      'packages/renderers/sdk/vendor/fonts: Projector Sans and Projector Mono, modified Mona Sans and Monaspace Neon at pinned commits (needs fontTools, Brotli and uharfbuzz at the versions scripts/fonts-requirements.txt pins)',
    outputs: [
      'packages/renderers/sdk/vendor/fonts/*.woff2',
      'packages/renderers/sdk/vendor/fonts/LICENSE-*.txt',
      'packages/renderers/sdk/vendor/fonts/vendor.json',
    ],
    inputs: ['packages/renderers/sdk/scripts/fonts.py', 'packages/renderers/sdk/scripts/fonts-requirements.txt'],
    generate: [{argv: ['python3', 'packages/renderers/sdk/scripts/fonts.py']}],
    check: {mode: 'none', reason: 'fetches the pinned upstream fonts from GitHub and needs fontTools and uharfbuzz'},
    needs: ['network'],
    fix: false,
  },
  {
    name: 'chart-palette',
    description: 'The calibrated chart palette in packages/renderers/sdk/src/tokens.ts',
    outputs: ['packages/renderers/sdk/src/tokens.ts'],
    inputs: [
      'packages/renderers/sdk/scripts/palette.mjs',
      'packages/renderers/sdk/scripts/calibration.mjs',
      'packages/renderers/sdk/scripts/colors.mjs',
    ],
    generate: [node('packages/renderers/sdk/scripts/palette.mjs')],
    check: {mode: 'none', reason: 'rewrites part of a hand-written file; rerun after changing the calibration'},
    needs: ['build'],
    fix: false,
  },
  {
    name: 'comparator-images',
    description: 'docs/images/comparators: the comparator examples drawn by the CLI and the real renderers',
    outputs: ['docs/images/comparators/**'],
    inputs: ['tools/scripts/comparator-examples.mjs', 'packages/comparators/**/*.comparator.yaml'],
    generate: [node('tools/scripts/comparator-examples.mjs')],
    check: {mode: 'none', reason: 'drawing needs a browser; not checked in CI'},
    needs: ['build', 'cli', 'browser'],
    fix: false,
  },
  {
    name: 'vscode-icon',
    description: "packages/integrations/vscode/media/icon.png, the Marketplace icon rendered from the brand's app icon",
    outputs: ['packages/integrations/vscode/media/icon.png'],
    inputs: ['brand/projections-app-icon.svg'],
    generate: [node('packages/integrations/vscode/scripts/icon.mjs')],
    check: {mode: 'none', reason: 'rendering needs headless Chromium'},
    needs: ['browser'],
    fix: false,
  },
  {
    name: 'api-fixtures',
    description: "The api renderer's compatibility fixtures, from real projects with the real extractors",
    outputs: ['packages/renderers/api/fixtures/**'],
    inputs: ['packages/renderers/api/scripts/fixtures.mjs'],
    generate: [node('packages/renderers/api/scripts/fixtures.mjs', 'dotnet', 'typescript', 'rust', 'go', 'graphql')],
    check: {mode: 'none', reason: "needs each ecosystem's toolchain"},
    needs: ['cli', 'toolchains'],
    fix: false,
  },
  {
    name: 'extractor-goldens',
    description: "Extractors' golden expected outputs, rewritten by their Rust tests",
    outputs: ['packages/extractors/*/tests/**/expected.json', 'packages/extractors/*/tests/fixtures/expected/**'],
    inputs: ['packages/extractors/*/src/**'],
    generate: [{argv: ['cargo', 'test', '--locked', '--workspace'], env: {PROJECTIONS_UPDATE_GOLDEN: '1'}}],
    check: {mode: 'tests', commands: [{argv: ['cargo', 'test', '--locked', '--workspace']}]},
    needs: ['rust'],
    fix: false,
  },
]

/** A first line announcing a generated file: a comment saying it was generated. */
const marker = /^(?:<!--|\/\/|#|\/\*)\s*(?:this file was )?(?:auto-?)?generated (?:by|from)\b/iu

/** Files whose first line announces they are generated (Markdown, code, JSON and YAML). */
export function markedFiles(root: string, files: readonly string[] = walkAll(root)): string[] {
  return files.filter(path => {
    if (!/\.(?:md|ts|js|mjs|json|ya?ml|rs)$/u.test(path)) return false
    try {
      return marker.test(readFileSync(join(root, path), 'utf8').slice(0, markerProbeLength).split('\n')[0] ?? '')
    } catch {
      return false
    }
  })
}

/** The generator whose outputs include `path`. */
export function generatorFor(path: string, registry: readonly Generator[] = generators): Generator | undefined {
  return registry.find(generator => matches(path, generator.outputs))
}

/** Generators whose inputs include one of `paths`. */
export function generatorsAffectedBy(paths: readonly string[], registry: readonly Generator[] = generators): Generator[] {
  return registry.filter(generator => paths.some(path => matches(path, generator.inputs) && !matches(path, generator.outputs)))
}

/** The committed files a generator's output globs match. */
export function outputFiles(root: string, generator: Generator, files?: readonly string[]): string[] {
  const all = files ?? walkAll(root)
  return all.filter(path => matches(path, generator.outputs))
}

/** Every file Git tracks or would track (not ignored), relative to `root`; outside Git, every file walked. */
export function walkAll(root: string): string[] {
  const listed = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '--', '.'])
  if (listed !== undefined) return listed.split('\n').filter(path => path !== '' && existsSync(join(root, path)))
  return [...walk(root), ...walk(root, '.github')]
}
