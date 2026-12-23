import type {DeclaredNouns} from '@githubnext/projections-renderer-sdk/protocol'

/**
 * The graph renderers' words (graph, dag, architecture, infrastructure and dependencies) for every kind the built-in
 * extractors draw on the graph canvas, but for the kinds only one extraction gives a meaning of its own
 * (`dependencyRelationshipNouns`, `dagRelationshipNouns`, `aspireRelationshipNouns`). The summary bar counts them in these
 * words, and so do the cards that count cards (a fold of cards removed together, a sibling block's tray, a neighbor
 * group), which say any other kind as written (`kindCountText`). A projection's own `presentation.kinds.<kind>.noun`
 * wins over them, and each renderer's `nounsOf` refines them for one document (`graphNounsOf`).
 */
export const declaredNouns = {
  // go-request-flows: routes, the functions that serve them and the sinks their flows reach.
  route: {singular: 'route', plural: 'routes'},
  handler: {singular: 'handler', plural: 'handlers'},
  middleware: {singular: 'middleware', plural: 'middleware'},
  function: {singular: 'function', plural: 'functions'},
  database: {singular: 'database', plural: 'databases'},
  cache: {singular: 'cache', plural: 'caches'},
  search: {singular: 'search service', plural: 'search services'},
  storage: {singular: 'storage service', plural: 'storage services'},
  queue: {singular: 'queue', plural: 'queues'},
  'web-service': {singular: 'web service', plural: 'web services'},
  service: {singular: 'service', plural: 'services'},
  'cloud-service': {singular: 'cloud service', plural: 'cloud services'},
  mail: {singular: 'mail service', plural: 'mail services'},
  flag: {singular: 'feature flag', plural: 'feature flags'},
  module: {singular: 'module', plural: 'modules'},
  // architecture/v0: a module's components.
  component: {singular: 'component', plural: 'components'},
  package: {singular: 'package', plural: 'packages'},
  // aspire-app-model: an AppHost's resources, by the kind of `Add*` call that adds them.
  'app-host': {singular: 'AppHost', plural: 'AppHosts'},
  project: {singular: 'project', plural: 'projects'},
  container: {singular: 'container', plural: 'containers'},
  executable: {singular: 'executable', plural: 'executables'},
  parameter: {singular: 'parameter', plural: 'parameters'},
  'connection-string': {singular: 'connection string', plural: 'connection strings'},
  'external-service': {singular: 'external service', plural: 'external services'},
  'database-server': {singular: 'database server', plural: 'database servers'},
  broker: {singular: 'broker', plural: 'brokers'},
  topic: {singular: 'topic', plural: 'topics'},
  subscription: {singular: 'subscription', plural: 'subscriptions'},
  environment: {singular: 'environment', plural: 'environments'},
  resource: {singular: 'resource', plural: 'resources'},
  // openrewrite-data-tables: build modules, their source files, the packages and types they use, and artifacts.
  source: {singular: 'source file', plural: 'source files'},
  'test-source': {singular: 'test source file', plural: 'test source files'},
  type: {singular: 'type', plural: 'types'},
  artifact: {singular: 'artifact', plural: 'artifacts'},
  // scip-file-references.
  file: {singular: 'file', plural: 'files'},
  // github-actions-jobs, drawn as a DAG.
  job: {singular: 'job', plural: 'jobs'},
  trigger: {singular: 'trigger', plural: 'triggers'},
  // terraform-infrastructure, terraform-modules and azure-what-if, on the infrastructure renderer.
  'data-source': {singular: 'data source', plural: 'data sources'},
  'resource-group': {singular: 'resource group', plural: 'resource groups'},
  variable: {singular: 'variable', plural: 'variables'},
  output: {singular: 'output', plural: 'outputs'},
  local: {singular: 'local value', plural: 'local values'},
  // The dependency managers' extractors, on the dependencies renderer: workspace members are drawn as workspaces, and
  // installed packages as packages (`displayKind`); `dependencyNouns` refines them for each document.
  workspace: {singular: 'workspace', plural: 'workspaces'},
  'external-package': {singular: 'package', plural: 'packages'},
  'project-reference': {singular: 'project reference', plural: 'project references'},
  'target-framework': {singular: 'target framework', plural: 'target frameworks'},
  target: {singular: 'target', plural: 'targets'},
  product: {singular: 'product', plural: 'products'},
  // Relationships: each dependency kind is a dependency of its sort; containment is drawn as boundaries.
  dependencies: {singular: 'dependency', plural: 'dependencies'},
  'depends-on': {singular: 'dependency', plural: 'dependencies'},
  'direct-dependency': {singular: 'direct dependency', plural: 'direct dependencies'},
  devDependencies: {singular: 'dev dependency', plural: 'dev dependencies'},
  peerDependencies: {singular: 'peer dependency', plural: 'peer dependencies'},
  optionalDependencies: {singular: 'optional dependency', plural: 'optional dependencies'},
  // aspire-app-model's references, openrewrite-data-tables' uses and imports, and a resource's link to its parent
  // resource.
  references: {singular: 'reference', plural: 'references'},
  uses: {singular: 'use', plural: 'uses'},
  imports: {singular: 'import', plural: 'imports'},
  parent: {singular: 'parent link', plural: 'parent links'},
  // Drawn as edges on the graph and DAG; architecture and infrastructure draw containment as boundaries, which their
  // `nounsOf` say.
  contains: {singular: 'containment link', plural: 'containment links'},
} as const satisfies DeclaredNouns

/**
 * The words of relationship kinds only a dependency manager's extraction gives a meaning to: a Swift product's
 * `includes` are its targets, a Composer project `replaces` another that it stands in for (a split monorepo's root),
 * and NuGet's `resolved` records a package's membership of a target, which the dependency graph leaves out of its count.
 * Only the dependency graph says them (`dependencyNouns`); any other graph counts a kind of the same name as written,
 * `includes (13)`, as an extraction that names its own kinds expects.
 */
export const dependencyRelationshipNouns = {
  includes: {singular: 'product target', plural: 'product targets'},
  replaces: {singular: 'replaced project', plural: 'replaced projects'},
  resolved: {singular: 'target membership', plural: 'target memberships'},
} as const satisfies DeclaredNouns

/**
 * A DAG's words for its ordering: `precedes` is a verb, counted as a dependency, as a job that needs another depends on
 * it (github-actions-jobs, drawn as a DAG). Only the `dag` renderer says them; another graph counts `precedes (2)`.
 */
export const dagRelationshipNouns = {
  'relationships:precedes': {singular: 'dependency', plural: 'dependencies'},
} as const satisfies DeclaredNouns

/**
 * An Aspire app model's words (aspire-app-model): a resource `waits-for` another to start first. Only the architecture
 * graph of a document with an AppHost says them (`architectureNouns`); anywhere else `waits-for` is counted as written.
 */
export const aspireRelationshipNouns = {
  'waits-for': {singular: 'start-up dependency', plural: 'start-up dependencies'},
} as const satisfies DeclaredNouns

/**
 * The manifest's nouns: every kind the built-in extractors draw, so the built-ins' rule that each has words holds, with
 * the words only one renderer says at run time (`graphNounsOf`).
 */
export const manifestNouns = {
  ...declaredNouns,
  ...dependencyRelationshipNouns,
  ...dagRelationshipNouns,
  ...aspireRelationshipNouns,
} as const satisfies DeclaredNouns
