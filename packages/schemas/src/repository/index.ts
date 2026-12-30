import type {TSchema} from 'typebox'
import * as fixtures from './fixtures.js'
import * as tooling from './tooling.js'

/** An internal schema for one of the repository's own files: written to `internal/<name>.json`, never published. */
export interface RepositorySchema {
  name: string
  title: string
  /** The files it describes, which .dollarlint.toml associates with it. */
  files: string
  schema: TSchema
}

export const repositorySchemas: RepositorySchema[] = [
  {name: 'portability', title: 'Portability exceptions', files: '.portability.yaml', schema: tooling.PortabilitySchema},
  {name: 'change-hues', title: 'Change hue exceptions', files: '.change-hues.yaml', schema: tooling.ChangeHuesSchema},
  {name: 'built-ins', title: 'Built-ins from public parts', files: '.built-ins/*/*.yaml', schema: tooling.BuiltInsSchema},
  {
    name: 'stages-pending',
    title: 'Built-ins pending the stage rules',
    files: '.built-ins/stages-pending.json',
    schema: tooling.StagesPendingSchema,
  },
  {name: 'silent-failures', title: 'Silent failure probes', files: '.silent-failures.yaml', schema: tooling.SilentFailuresSchema},
  {name: 'upgrade-cases', title: 'Upgrade test cases', files: 'tools/scripts/upgrade/cases.yaml', schema: tooling.UpgradeCasesSchema},
  {
    name: 'upgrade-known',
    title: 'Upgrade test known failures',
    files: 'tools/scripts/upgrade/known.json',
    schema: tooling.UpgradeKnownSchema,
  },
  {
    name: 'upgrade-release',
    title: 'Upgrade test release',
    files: 'tools/scripts/upgrade/release.json',
    schema: tooling.UpgradeReleaseSchema,
  },
  {name: 'clippy', title: 'Clippy configuration', files: 'packages/cli/clippy.toml', schema: tooling.ClippySchema},
  {name: 'verus', title: 'Verus pins', files: 'packages/engine/verified/verus.toml', schema: tooling.VerusSchema},
  {name: 'coverage-gates', title: 'Rust coverage gates', files: '.cargo/coverage.json', schema: tooling.CoverageGatesSchema},
  {name: 'notices', title: 'Third-party notices', files: 'notices/notices.json', schema: tooling.NoticesSchema},
  {
    name: 'removed-in-v1',
    title: 'Fields removed in v1',
    files: 'packages/schemas/removed-in-v1.json',
    schema: tooling.RemovedInV1Schema,
  },
  {
    name: 'machines-baseline',
    title: 'Lifecycle rule baseline',
    files: 'tools/scripts/check-machines/baseline.json',
    schema: tooling.MachinesBaselineSchema,
  },
  {
    name: 'dotnet-packages',
    title: '.NET packages',
    files: 'packages/extractors/sdk-dotnet/packages.json',
    schema: tooling.DotnetPackagesSchema,
  },
  {
    name: 'engine-measurements',
    title: 'Engine measurements',
    files: 'docs/design/engine-measurements.json',
    schema: tooling.EngineMeasurementsSchema,
  },
  {
    name: 'upstream-components',
    title: 'Vendored shadcn/ui release',
    files: 'packages/host/core/src/ui/components/upstream/manifest.json',
    schema: tooling.UpstreamComponentsSchema,
  },
  {
    name: 'vscode-theme',
    title: 'Captured VS Code theme',
    files: 'packages/host/vscode-ui/fixtures/themes/*.json',
    schema: fixtures.VscodeThemeSchema,
  },
  {
    name: 'example-cases',
    title: 'Sample extractor cases',
    files: 'examples/extractors/*/test/cases.json',
    schema: fixtures.ExampleCasesSchema,
  },
  {
    name: 'extractor-case',
    title: "A built-in extractor's end-to-end case",
    files: 'packages/extractors/*/tests/cases/*/case.yaml',
    schema: fixtures.ExtractorCaseSchema,
  },
  {
    name: 'extractor-case-failure',
    title: 'The failure an end-to-end case expects',
    files: 'packages/extractors/*/tests/cases/*/expected*-failure.json',
    schema: fixtures.ExtractorCaseFailureSchema,
  },
  {
    name: 'extractor-case-warnings',
    title: 'The warnings an end-to-end case expects',
    files: 'packages/extractors/*/tests/cases/*/expected*-warnings.json',
    schema: fixtures.ExtractorCaseWarningsSchema,
  },
  {
    name: 'comparator-golden',
    title: "An original comparator's recorded verdicts",
    files: 'packages/comparators/rules/tests/golden/*.json',
    schema: fixtures.ComparatorGoldenSchema,
  },
  {
    name: 'conformance',
    title: 'Engine conformance corpus',
    files: 'packages/schemas/fixtures/conformance.json',
    schema: fixtures.ConformanceSchema,
  },
  {
    name: 'diagnostics-snapshot',
    title: "The engine's diagnostics snapshot",
    files: 'packages/engine/tests/fixtures/diagnostics.json',
    schema: fixtures.DiagnosticsSnapshotSchema,
  },
  {
    name: 'sdk-protocol',
    title: 'Extractor SDK protocol cases',
    files: 'packages/schemas/fixtures/sdk/protocol.json',
    schema: fixtures.ExtractorHelpersSchema,
  },
  {
    name: 'attribution-notices',
    title: 'Attribution notice cases',
    files: 'packages/schemas/fixtures/attribution-notices.json',
    schema: fixtures.AttributionNoticesSchema,
  },
  {
    name: 'token-weights',
    title: 'Token estimator weight tables',
    files: 'packages/tokens/weights/*.json',
    schema: fixtures.TokenWeightsSchema,
  },
  {
    name: 'token-corpus',
    title: 'Token calibration synthetic text',
    files: 'tools/scripts/tokens/synthetic.json',
    schema: fixtures.TokenCorpusSchema,
  },
  {
    name: 'token-estimates',
    title: 'Token estimate cases',
    files: 'packages/schemas/fixtures/token-estimates.json',
    schema: fixtures.TokenEstimatesSchema,
  },
  {name: 'sdks', title: 'Extractor SDKs', files: '.sdks/*.yaml', schema: tooling.SdkSchema},
  {
    name: 'sdk-round-trip',
    title: 'Extractor SDK round-trip cases',
    files: 'packages/schemas/fixtures/sdk/round-trip.json',
    schema: fixtures.SdkRoundTripSchema,
  },
  {
    name: 'sdk-cases',
    title: 'Extractor SDK conformance cases',
    files: 'packages/schemas/fixtures/sdk/{composition,preservation,well-formed,failures,result}.json',
    schema: fixtures.SdkCasesSchema,
  },
  {
    name: 'sdk-gaps',
    title: 'Extractor SDK conformance gaps',
    files: 'packages/schemas/fixtures/sdk/gaps.json',
    schema: fixtures.SdkGapsSchema,
  },
  {
    name: 'sdk-contract',
    title: 'Extractor SDK contract',
    files: 'packages/schemas/fixtures/sdk/contract.json',
    schema: fixtures.SdkContractSchema,
  },
  {
    name: 'missing-input-notices',
    title: 'Missing input notice cases',
    files: 'packages/schemas/fixtures/missing-input-notices.json',
    schema: fixtures.MissingInputNoticesSchema,
  },
  {
    name: 'no-changes-wording',
    title: 'No-changes wording cases',
    files: 'packages/schemas/fixtures/no-changes-wording.json',
    schema: fixtures.NoChangesWordingSchema,
  },
  {
    name: 'pep440-versions',
    title: 'PEP 440 version cases',
    files: 'packages/schemas/fixtures/pep440-versions.json',
    schema: fixtures.Pep440VersionsSchema,
  },
]

/** A JSON object, whose fields are still unchecked. */
const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** `schema` as an internal JSON Schema document. */
export function repositorySchemaDocument({title, files, schema}: RepositorySchema): Record<string, unknown> {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- the schema's JSON form, not a clone: drops TypeBox's non-JSON keys and undefined values
  const parsed: unknown = JSON.parse(JSON.stringify(schema))
  if (!isJsonObject(parsed)) throw new Error(`${title}'s schema is not a JSON object`)
  const {description, ...json} = parsed
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `${title} (internal)`,
    description: `${typeof description === 'string' && description ? `${description} ` : ''}Generated from packages/schemas/src/repository; internal and unversioned, never published. Validates ${files} (see .dollarlint.toml).`,
    ...json,
  }
}
