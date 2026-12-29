// The sdkgen generator's entry in the registry of generated files (generated.ts): every file tools/sdkgen writes, one
// per SDK and more, and what it reads.
import type {Command} from './repo.ts'
import type {Generator} from './generated.ts'

const node = (...argv: string[]): Command => ({argv: ['node', ...argv]})

/** tools/sdkgen, which writes what every extractor SDK shares. */
export const sdkgenGenerator: Generator = {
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
    'packages/extractors/sdk-swift/Sources/ProjectionsExtractor/Generated/*.swift',
    'packages/extractors/sdk-swift/Sources/ProjectionsExtractor/Generated/Domains/*.swift',
    'packages/extractors/sdk-swift/Sources/ProjectionsExtractorTesting/Generated/Messages.swift',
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
}
